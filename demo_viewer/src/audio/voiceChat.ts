import type { EntityKey, Vec3 } from '../replay/types.ts';
import { levelAt } from './curve.ts';
import type { Mixer } from './mixer.ts';
import type { SourceShape, SoundWorld } from './types.ts';
import { firstAt, opusSeconds, parseVoicePacket, parseVoiceReply, type VoiceRecord } from './voicePackets.ts';
import type { VoicePool } from './voicePool.ts';

// Voices of real people: they come from the launcher of this PC, stay in memory, and go
// to the speakers only.

/** Packets are decoded this far ahead of the replay, in milliseconds. */
const AHEAD_MS = 400;
/** What somebody says is this late, in seconds, so that a late packet makes no gap. */
const DELAY = 0.08;
/** A packet of a running stream may come this much later than its sound ends. */
const EARLY = 0.15;
/** Sound that is planned farther ahead than this, in seconds, does not fit the replay any more. */
const DRIFT = 0.6;
/** Speech is not understandable outside of these speeds. */
const SLOWEST = 0.5, FASTEST = 2;
/** Time between two questions for new records, in milliseconds, and after an error. */
const ASK_MS = 1500, RETRY_MS = 5000;
/** Height of the mouth above the feet, in metres. */
const MOUTH = 1.55;
/** A speaker who said nothing for this long gives back the decoder, in seconds. */
const FORGET = 20;
const GLIDE = 0.04;
/** Seconds in which a voice ends that must stop now. */
const CUT = 0.02;
/** Frames that are nearer to each other than this, in seconds, belong together. */
const JOIN = 0.004;

interface Speaker {
  readonly decoder: AudioDecoder;
  readonly volume: GainNode;
  readonly pan: StereoPannerNode;
  readonly place: Vec3;
  heard: number;
  side: number;
  /** Audio time at which the next frame starts. */
  cursor: number;
  /** Audio time at which the last decoded frame ends. */
  end: number;
  used: number;
  readonly sources: Set<AudioBufferSourceNode>;
  /** Number of the last frame, or -1 at the start of a stream. */
  frame: number;
}

/** `gaps` counts the pauses inside of a stream, `lost` the frames that are missing. */
export interface VoiceStats { records: number; damaged: number; frames: number; lost: number; gaps: number; speakers: number; done: boolean; supported: boolean }

/** The voice chat of the demo, at the mouths of the speakers. */
export class VoiceChat {
  readonly stats: VoiceStats = { records: 0, damaged: 0, frames: 0, lost: 0, gaps: 0, speakers: 0, done: false, supported: typeof AudioDecoder !== 'undefined' };
  private readonly context: AudioContext;
  private readonly mixer: Mixer;
  private readonly pool: VoicePool;
  private readonly world: SoundWorld;
  private readonly at: (tMs: number) => number;
  private shape: SourceShape | null = null;
  private output: string | null = null;
  private records: VoiceRecord[] = [];
  private next = 0;
  private readonly speakers = new Map<number, Speaker>();
  private readonly entities = new Map<number, EntityKey>();
  private session: string | null = null;
  private request: AbortController | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(context: AudioContext, mixer: Mixer, pool: VoicePool, world: SoundWorld, at: (tMs: number) => number) {
    this.context = context;
    this.mixer = mixer;
    this.pool = pool;
    this.world = world;
    this.at = at;
  }

  /** How voices get quieter with the distance: the source of the player prefab. */
  setShape(shape: SourceShape, output: string | null): void { this.shape = shape; this.output = output; }

  /** Voices of this session of the launcher, or of none. */
  open(session: string | null): void {
    this.close();
    this.session = session;
    this.stats.done = false;
    if (session !== null && this.stats.supported) void this.ask(session, 0);
  }

  close(): void {
    this.request?.abort();
    clearTimeout(this.timer);
    this.silence();
    this.session = null;
    this.records = [];
    this.stats.records = 0;
    this.entities.clear();
  }

  private async ask(session: string, from: number): Promise<void> {
    this.request = new AbortController();
    let next = from, wait = ASK_MS;
    try {
      const reply = await fetch(`/api/live/${encodeURIComponent(session)}/voices?from=${from}`, { signal: this.request.signal });
      if (reply.status === 404) return;
      if (!reply.ok) throw new Error(String(reply.status));
      const { records, last, next: following } = parseVoiceReply(new Uint8Array(await reply.arrayBuffer()));
      if (session !== this.session) return;
      for (const record of records) this.records.push(record);
      this.stats.records = this.records.length;
      next = following;
      if (last) { this.stats.done = true; return; }
      if (records.length > 0) wait = 0;
    } catch {
      if (session !== this.session) return;
      wait = RETRY_MS;
    }
    this.timer = setTimeout(() => void this.ask(session, next), wait);
  }

  /** After a seek: what comes from this time on, and nothing of before. */
  seek(tMs: number): void {
    this.silence();
    this.next = firstAt(this.records, tMs);
    this.entities.clear();
  }

  /** End all voices, for a seek or when nothing is heard. */
  silence(): void {
    for (const speaker of this.speakers.values()) this.drop(speaker);
    this.speakers.clear();
  }

  private drop(speaker: Speaker): void {
    if (speaker.decoder.state !== 'closed') speaker.decoder.close();
    if (speaker.sources.size === 0 || this.context.state !== 'running') {
      speaker.volume.disconnect();
      speaker.pan.disconnect();
      return;
    }
    const now = this.context.currentTime;
    speaker.volume.gain.setTargetAtTime(0, now, CUT / 5);
    for (const source of speaker.sources) source.stop(now + CUT);
  }

  /** Send the packets that are due to the decoder. */
  update(poseMs: number, speed: number): void {
    if (!this.shape || this.records.length === 0) return;
    if (speed < SLOWEST || speed > FASTEST) {
      if (this.speakers.size > 0) this.silence();
      this.next = firstAt(this.records, poseMs);
      return;
    }
    // Records that arrive late do not start in the past.
    while (this.next < this.records.length && this.records[this.next].tMs < poseMs - 200) this.next++;
    const until = poseMs + AHEAD_MS * Math.max(1, speed);
    for (; this.next < this.records.length && this.records[this.next].tMs <= until; this.next++) this.take(this.records[this.next]);
  }

  /** Follow the speakers. Runs some times per second. */
  move(): void {
    const now = this.context.currentTime;
    for (const [id, speaker] of this.speakers) {
      if (now - speaker.used > FORGET && now > speaker.cursor) {
        this.drop(speaker);
        this.speakers.delete(id);
        continue;
      }
      if (!this.placeOf(id, speaker.place)) continue;
      const heard = this.levelOf(speaker.place), side = this.sideOf(speaker.place);
      if (Math.abs(heard - speaker.heard) > 0.005 * speaker.heard + 0.0002) { speaker.volume.gain.setTargetAtTime(heard, now, GLIDE); speaker.heard = heard; }
      if (Math.abs(side - speaker.side) > 0.01) { speaker.pan.pan.setTargetAtTime(side, now, GLIDE); speaker.side = side; }
    }
    this.stats.speakers = this.speakers.size;
  }

  private levelOf(place: Readonly<Vec3>): number {
    const { shape } = this;
    return shape ? shape.volume * levelAt(shape, this.pool.distance(place)) : 0;
  }

  private sideOf(place: Readonly<Vec3>): number {
    const { place: ear, right } = this.pool.listener;
    const distance = this.pool.distance(place);
    if (distance < 0.3) return 0;
    return Math.max(-1, Math.min(1, ((place[0] - ear[0]) * right[0] + (place[1] - ear[1]) * right[1] + (place[2] - ear[2]) * right[2]) / distance));
  }

  private placeOf(id: number, out: Vec3): boolean {
    let entity = this.entities.get(id);
    if (entity === undefined || !this.world.row(entity)) {
      entity = undefined;
      const start = `${id}:`;
      for (const player of this.world.players) if (player.entity.startsWith(start)) { entity = player.entity; break; }
      if (entity === undefined) return false;
      this.entities.set(id, entity);
    }
    const place = this.world.place(entity);
    if (!place) return false;
    out[0] = place[0]; out[1] = place[1] + MOUTH; out[2] = place[2];
    return true;
  }

  private take(record: VoiceRecord): void {
    const packet = parseVoicePacket(record.payload);
    if (!packet) { this.stats.damaged++; return; }
    let speaker = this.speakers.get(record.speaker);
    if (!speaker) {
      const place: Vec3 = [0, 0, 0];
      if (!this.placeOf(record.speaker, place)) return;
      speaker = this.create(place, packet.rate);
      this.speakers.set(record.speaker, speaker);
    }
    const now = this.context.currentTime;
    speaker.used = now;
    const due = this.at(record.tMs) + DELAY;
    const { speed } = this.pool;
    // After a pause, or when it ran away from the replay, a stream starts at its time.
    const early = speaker.frame < 0 ? 0 : EARLY;
    if (speaker.cursor < Math.max(due - early, now) || speaker.cursor > due + DRIFT) {
      if (speaker.frame >= 0) this.stats.gaps++;
      speaker.cursor = Math.max(due, now);
    }
    for (const part of packet.parts) {
      if (part.kind === 'end') speaker.frame = -1;
      else if (part.kind === 'silence') speaker.cursor += part.samples / packet.rate / speed;
      else {
        const missing = speaker.frame < 0 ? 0 : part.number - speaker.frame - 1;
        const seconds = opusSeconds(part.data) / speed;
        if (missing > 0 && missing < 10) { speaker.cursor += missing * seconds; this.stats.lost += missing; }
        speaker.frame = part.number;
        this.stats.frames++;
        // The time of a frame comes back with its sound. It is the audio time here.
        speaker.decoder.decode(new EncodedAudioChunk({ type: 'key', timestamp: Math.round(speaker.cursor * 1e6), data: part.data }));
        speaker.cursor += seconds;
      }
    }
  }

  private create(place: Vec3, rate: number): Speaker {
    const { context } = this;
    const volume = context.createGain(), pan = context.createStereoPanner();
    const heard = this.levelOf(place), side = this.sideOf(place);
    volume.gain.value = heard;
    pan.pan.value = side;
    volume.connect(pan).connect(this.mixer.input(this.output));
    const decoder = new AudioDecoder({
      output: data => this.sound(speaker, data),
      error: () => { this.stats.damaged++; },
    });
    const speaker: Speaker = { decoder, volume, pan, place, heard, side, cursor: 0, end: 0, used: context.currentTime, sources: new Set(), frame: -1 };
    decoder.configure({ codec: 'opus', sampleRate: rate, numberOfChannels: 1 });
    return speaker;
  }

  private sound(speaker: Speaker, data: AudioData): void {
    const { context, pool: { speed } } = this;
    const buffer = context.createBuffer(1, data.numberOfFrames, data.sampleRate);
    data.copyTo(buffer.getChannelData(0), { planeIndex: 0, format: 'f32-planar' });
    const due = data.timestamp / 1e6;
    data.close();
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = speed;
    if (speaker.decoder.state === 'closed') return;
    source.connect(speaker.volume);
    source.onended = () => speaker.sources.delete(source);
    speaker.sources.add(source);
    // Frames that follow each other join without a gap.
    const start = Math.max(Math.abs(due - speaker.end) < JOIN ? speaker.end : due, context.currentTime);
    source.start(start);
    speaker.end = start + buffer.duration / speed;
  }
}
