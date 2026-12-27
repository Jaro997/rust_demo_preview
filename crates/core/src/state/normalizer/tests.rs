use super::*;
use crate::contract::{Event, F32, Req, SteamId};
use crate::decode::{ChatPayload, FlagsPayload, ObservationBody, PositionPayload, TickPayload};
use crate::state::test_helpers::*;

struct HookSink {
    seen: Vec<(i64, u64)>,
    events: Vec<Event>,
}

impl Sink for HookSink {
    fn before_event(&mut self, world: &World, event: &Event) -> Result<(), ContractError> {
        self.seen.push((world.after_seq(), event.seq()));
        Ok(())
    }

    fn event(&mut self, event: Event) {
        self.events.push(event);
    }
}

struct FailingSink;

impl Sink for FailingSink {
    fn before_event(&mut self, _world: &World, _event: &Event) -> Result<(), ContractError> {
        Err(ContractError::conflict("sink", "rejected"))
    }

    fn event(&mut self, _event: Event) {}
}

#[test]
fn observe_before_event_runs_before_apply() {
    let mut normalizer = Normalizer::new(&test_header(31_000, None));
    let mut sink = HookSink {
        seen: Vec::new(),
        events: Vec::new(),
    };
    normalizer
        .observe(entity_observation(0, 3, network_only(11)), &mut sink)
        .expect("observe with hook");
    assert_eq!(sink.events.len(), 1);
    assert_eq!(sink.seen, vec![(-1, 0)]);
    assert_eq!(normalizer.world().after_seq(), 0);
}

#[test]
fn a_sink_error_leaves_the_world_unchanged() {
    let mut normalizer = Normalizer::new(&test_header(31_000, None));
    let mut sink = FailingSink;
    let error = normalizer
        .observe(entity_observation(0, 3, network_only(11)), &mut sink)
        .expect_err("the sink rejects the event");
    assert!(matches!(error, ContractError::Conflict { .. }), "{error}");
    assert!(normalizer.world().entities().is_empty());
    assert_eq!(normalizer.world().after_seq(), -1);
}

#[test]
fn collect_sink_buffers_until_taken() {
    let mut normalizer = Normalizer::new(&test_header(31_000, None));
    let mut sink = CollectSink::default();
    normalizer
        .observe(entity_observation(0, 5, network_only(3)), &mut sink)
        .expect("first spawn");
    normalizer
        .observe(entity_observation(1, 6, network_only(4)), &mut sink)
        .expect("second spawn");
    let events = sink.take_events();
    assert_eq!(events.len(), 2);
    let Event::Spawn(body) = &events[0] else {
        panic!("expected spawn");
    };
    assert_eq!(body.entity.network(), 5);
    assert_eq!(sink.take_events().len(), 0);
}

#[test]
fn catalog_only_matches_full_reduction() {
    use crate::contract::ObservedIdentity;
    let steam = 9_007_199_254_740_995_u64;
    let mut full = Normalizer::new(&test_header(31_000, Some(steam)));
    let mut catalog = Normalizer::new(&test_header(31_000, Some(steam)));
    let mut full_sink = CollectSink::default();
    let mut catalog_sink = CatalogSink::default();
    let spawn = entity_observation(0, 1, player_parts(steam, "Rec"));
    let position = |t_ms: u64, x: f32| {
        position_observation(
            t_ms,
            1,
            PositionPayload {
                position: [finite_f32(x), F32::ZERO, F32::ZERO],
                rotation: [F32::ZERO; 3],
                parent_id: None,
            },
        )
    };
    let tick = |t_ms: u64, x: f32| {
        tick_observation(
            t_ms,
            TickPayload {
                position: Some([finite_f32(x), F32::ZERO, F32::ZERO].map(Some)),
                model_state: None,
                parent: None,
            },
        )
    };
    let flags = |t_ms: u64| {
        observation(
            t_ms,
            ObservationBody::Flags(FlagsPayload {
                target_id: 1,
                flags: 0,
            }),
        )
    };
    let chat = |t_ms: u64| {
        observation(
            t_ms,
            ObservationBody::Chat(ChatPayload {
                channel: 0,
                sender: ObservedIdentity {
                    steam_id: Req(Some(SteamId(steam))),
                    name: Req(Some("Rec".to_owned())),
                },
                text: "hello".to_owned(),
            }),
        )
    };
    let observations = [
        spawn,
        position(1, 1.0),
        tick(2, 2.0),
        flags(3),
        chat(4),
        position(5, 3.0),
        chat(6),
    ];
    for observation in observations {
        full.observe(observation.clone(), &mut full_sink)
            .expect("full reduction");
        catalog
            .observe(observation, &mut catalog_sink)
            .expect("catalog reduction");
    }
    assert_eq!(catalog.world().after_seq(), full.world().after_seq());
    assert_eq!(
        catalog.world().entities().len(),
        full.world().entities().len()
    );
    let full_events = full_sink.take_events();
    // Live samples become patches; the later position sample is an alternate
    // entity position on the recorder-bound entity, so the recorder
    // translation discards it. Flags stay out of the catalog.
    assert!(
        full_events
            .iter()
            .any(|event| matches!(event, Event::Patch(_))),
        "live samples emit patches"
    );
    assert!(
        full_events
            .iter()
            .any(|event| matches!(event, Event::Flags(_))),
        "flags are scope-only events"
    );
    let full_kept: Vec<Event> = full_events
        .into_iter()
        .filter(|event| matches!(event, Event::Spawn(_) | Event::Remove(_) | Event::Chat(_)))
        .collect();
    assert_eq!(catalog_sink.take_events(), full_kept);
}

#[test]
fn non_state_event_kinds_pass_through() {
    use crate::decode::{
        ConvarPayload, FlagsPayload, FxPayload, GroupPayload, SyncPayload, TokenPayload,
        VoicePayload,
    };
    let mut normalizer = Normalizer::new(&test_header(31_000, None));
    let mut sink = CollectSink::default();
    let effect = FxPayload {
        pooled_string_id: 42,
        pooled_string_name: None,
        effect_type: None,
        number: None,
        target_id: None,
        origin: None,
        normal: None,
        scale: None,
        bone: None,
        source_steam_id: None,
        distance_override: None,
        source_entity_id: None,
    };
    let non_state = [
        observation(0, ObservationBody::Effect(effect)),
        observation(
            1,
            ObservationBody::Convar(ConvarPayload { values: Vec::new() }),
        ),
        observation(
            2,
            ObservationBody::Flags(FlagsPayload {
                target_id: 7,
                flags: 1,
            }),
        ),
        observation(
            3,
            ObservationBody::Sync(SyncPayload {
                target_id: 7,
                sync_kind: 1,
                value: crate::contract::SyncValue::Raw { value: 9 },
                secondary_id: None,
            }),
        ),
        observation(
            4,
            ObservationBody::Group(GroupPayload {
                target_id: 7,
                token: 7,
            }),
        ),
        observation(5, ObservationBody::Token(TokenPayload { token: 7 })),
        observation(
            6,
            ObservationBody::Voice(VoicePayload {
                speaker_id: 1,
                bytes: 200,
                file: None,
                offset: None,
            }),
        ),
    ];
    for body in non_state {
        normalizer
            .observe(body, &mut sink)
            .expect("non-state events pass through");
    }
    let events = sink.take_events();
    assert_eq!(
        events.len(),
        7,
        "each non-state kind emits one event, got {events:?}"
    );
}

#[test]
fn stat_observations_emit_each_time() {
    use crate::contract::{ObservedIdentity, StatValue, StatValueType};
    use crate::decode::StatPayload;
    let mut normalizer = Normalizer::new(&test_header(31_000, None));
    let mut sink = CollectSink::default();
    let stat = || {
        observation(
            0,
            ObservationBody::Stat(StatPayload {
                name: "crafted".to_owned(),
                subject: ObservedIdentity {
                    steam_id: Req::null(),
                    name: Req(Some("Bob".to_owned())),
                },
                value: StatValue {
                    value_type: StatValueType::Number,
                    value: Req(Some("2".to_owned())),
                },
            }),
        )
    };
    normalizer.observe(stat(), &mut sink).expect("first stat");
    normalizer.observe(stat(), &mut sink).expect("repeat stat");
    let events = sink.take_events();
    assert_eq!(events.len(), 2, "repetition is kept, got {events:?}");
    assert!(
        matches!(&events[0], Event::Stat(_)) && matches!(&events[1], Event::Stat(_)),
        "both are stats"
    );
}

#[test]
fn source_cursor_counts_sub_events_within_one_record() {
    let mut cursor = SourceCursor::default();
    let raw = EventSource {
        record: 4,
        offset: 10,
        raw_type: 145,
        sub_event: 99,
    };
    assert_eq!(cursor.source_for(&raw).sub_event, 0);
    assert_eq!(cursor.source_for(&raw).sub_event, 1);
    let next = EventSource {
        record: 5,
        offset: 20,
        raw_type: 150,
        sub_event: 0,
    };
    let source = cursor.source_for(&next);
    assert_eq!((source.record, source.sub_event), (5, 0));
    cursor.mark(10);
    assert_eq!(cursor.last_time(), 10);
}

#[test]
fn source_cursor_rejects_time_regression_and_overflow() {
    let mut cursor = SourceCursor::default();
    cursor.mark(5);
    assert!(cursor.check(4, 10).is_err());
    assert!(cursor.check(11, 10).is_err());
    assert!(cursor.check(5, 10).is_ok());
}

#[test]
fn gap_log_keeps_first_and_last_occurrence_per_kind() {
    let mut gaps = GapLog::default();
    gaps.log(30, GapKind::RecorderBinding);
    gaps.log(10, GapKind::RecorderBinding);
    gaps.log(20, GapKind::InventoryBinding);
    let gaps = gaps.coverage_gaps();
    assert_eq!(gaps.len(), 2);
    assert_eq!((gaps[0].from_ms, gaps[0].to_ms), (10, 30));
    assert_eq!(gaps[0].detail, GapKind::RecorderBinding.detail());
}

#[test]
fn pending_observations_reject_a_new_network_at_the_limit() {
    let mut pending = PendingObservations::default();
    for network in 1..=MAX_COLLECTION as u64 {
        pending
            .buffer(network, &network_only(1))
            .expect("below the limit");
    }
    let error = pending
        .buffer(MAX_COLLECTION as u64 + 1, &network_only(1))
        .expect_err("the limit rejects a new network");
    assert!(matches!(error, ContractError::Limit { .. }), "{error}");
    assert_eq!(pending.len(), MAX_COLLECTION);
    pending
        .buffer(1, &network_only(1))
        .expect("a known network is still accepted");
}

fn signal_observation(t_ms: u64, network: u64, signal: u32, text: Option<&str>) -> Observation {
    observation(
        t_ms,
        ObservationBody::Signal {
            network: std::num::NonZeroU64::new(network).expect("nonzero"),
            payload: crate::decode::SignalPayload {
                signal,
                text: text.map(str::to_owned),
            },
        },
    )
}

fn child_of(parent: u64) -> crate::decode::PartialComponents {
    crate::decode::PartialComponents {
        parent: Some(crate::decode::PartialParent {
            network_id: crate::decode::Supplied::Value(crate::contract::U64Str(parent)),
            bone: crate::decode::Supplied::Absent,
        }),
        ..network_only(7)
    }
}

#[test]
fn a_signal_names_the_player_that_holds_its_entity() {
    let mut normalizer = Normalizer::new(&test_header(31_000, None));
    let mut sink = CollectSink::default();
    // Player 1 holds 2; 3 is a child of 2, and 4 has no parent.
    for (network, parts) in [
        (1, player_parts(5, "Bob")),
        (2, child_of(1)),
        (3, child_of(2)),
        (4, network_only(7)),
    ] {
        normalizer
            .observe(entity_observation(0, network, parts), &mut sink)
            .expect("spawn");
    }
    sink.take_events();
    for (network, text, player) in [
        (1, Some("wave"), Some(1)),
        (2, None, Some(1)),
        (3, None, None),
        (4, None, None),
    ] {
        normalizer
            .observe(signal_observation(10, network, 9, text), &mut sink)
            .expect("signal");
        let events = sink.take_events();
        let [Event::Signal(body)] = &events[..] else {
            panic!("expected one signal, got {events:?}");
        };
        assert_eq!((body.t_ms, body.signal), (10, 9));
        assert_eq!(body.entity.network(), network);
        assert_eq!(body.text.0.as_deref(), text);
        assert_eq!(body.player.0.map(EntityKey::network), player);
    }
}

#[test]
fn a_signal_without_its_entity_is_counted_and_dropped() {
    let mut normalizer = Normalizer::new(&test_header(31_000, None));
    let mut sink = CollectSink::default();
    normalizer
        .observe(entity_observation(0, 1, player_parts(5, "Bob")), &mut sink)
        .expect("spawn");
    normalizer
        .observe(remove_observation(1, 1, 0), &mut sink)
        .expect("remove");
    sink.take_events();
    for network in [1, 2] {
        normalizer
            .observe(signal_observation(2, network, 0, None), &mut sink)
            .expect("dropped");
    }
    assert_eq!(sink.take_events(), []);
    assert_eq!(
        normalizer.warning_diagnostics(),
        ["2 signal(s) dropped because their entity is not in the world."]
    );
}

fn emote_observation(t_ms: u64, network: u64, change: EmoteChange) -> Observation {
    let network = std::num::NonZeroU64::new(network).expect("nonzero");
    observation(t_ms, ObservationBody::Emote { network, change })
}

/// A player packet during a looped emote, or without one.
fn dancer(t_ms: u64, id: Option<u32>) -> Observation {
    let mut parts = player_parts(5, "Bob");
    parts.emote = id.map(|id| EmoteComponent {
        id,
        start_ms: t_ms,
        rps: None,
    });
    entity_observation(t_ms, 1, parts)
}

#[test]
fn an_emote_lasts_from_its_start_to_its_cancel() {
    let mut normalizer = Normalizer::new(&test_header(31_000, None));
    let mut sink = CollectSink::default();
    let rps = EmoteChange::Rps {
        hand: 1,
        outcome: 2,
    };
    let mut emotes = Vec::new();
    for observed in [
        // Nobody is there yet.
        emote_observation(0, 1, EmoteChange::Start(7)),
        dancer(1, None),
        emote_observation(2, 1, EmoteChange::Cancel),
        emote_observation(3, 1, rps),
        emote_observation(10, 1, EmoteChange::Start(7)),
        // The server repeats a looped emote, and leaves out the others.
        dancer(11, Some(7)),
        dancer(12, None),
        emote_observation(13, 1, rps),
        emote_observation(14, 1, EmoteChange::Cancel),
        emote_observation(20, 1, EmoteChange::Start(7)),
        emote_observation(30, 1, EmoteChange::Start(7)),
        dancer(31, Some(8)),
    ] {
        normalizer.observe(observed, &mut sink).expect("valid");
        emotes.extend(sink.take_events().iter().map(|event| match event {
            Event::Spawn(body) => (body.t_ms, body.components.emote.clone()),
            Event::Patch(body) => {
                let clear = [ComponentName::Emote];
                assert_eq!(body.clear == clear, body.set.emote.is_none());
                (body.t_ms, body.set.emote.clone())
            }
            other => panic!("unexpected {other:?}"),
        }));
    }
    let emote = |id, start_ms| EmoteComponent {
        id,
        start_ms,
        rps: None,
    };
    let result = RpsResult {
        t_ms: 13,
        hand: 1,
        outcome: 2,
    };
    let decided = EmoteComponent {
        rps: Some(result),
        ..emote(7, 10)
    };
    assert_eq!(
        emotes,
        [
            (1, None),
            (10, Some(emote(7, 10))),
            (13, Some(decided)),
            (14, None),
            (20, Some(emote(7, 20))),
            (30, Some(emote(7, 30))),
            (31, Some(emote(8, 31))),
        ]
    );
}

#[test]
fn a_player_can_appear_in_the_middle_of_a_looped_emote() {
    let mut normalizer = Normalizer::new(&test_header(31_000, None));
    let mut sink = CollectSink::default();
    normalizer
        .observe(dancer(40, Some(7)), &mut sink)
        .expect("spawn");
    let events = sink.take_events();
    let [Event::Spawn(body)] = &events[..] else {
        panic!("expected spawn, got {events:?}");
    };
    let emote = body.components.emote.as_ref().expect("emote");
    assert_eq!((emote.id, emote.start_ms), (7, 40));
}
