/** Files to ask for, or the address of the server. */
export type StreamRequest = { readonly url: string } | { readonly files: readonly { readonly number: number; readonly target: string }[] };

/** A file that has arrived, or the end of the connection: everything that is still
 * missing has failed. */
export type StreamReply = { readonly number: number; readonly status: number; readonly buffer: ArrayBuffer } | { readonly closed: true };

/** Holds the connection for `FileStream`. Large files come together here, while the page
 * draws its pictures. */
let address = '';
let socket: WebSocket | undefined;
let waiting: string[] = [];

const post = (reply: StreamReply, transfer: Transferable[] = []): void => { (self as unknown as Worker).postMessage(reply, transfer); };

function connect(): WebSocket {
  const next = new WebSocket(address);
  next.binaryType = 'arraybuffer';
  let head: Uint32Array | undefined;
  next.onopen = () => {
    for (const message of waiting) next.send(message);
    waiting = [];
  };
  next.onmessage = ({ data }: MessageEvent<ArrayBuffer>) => {
    if (!head) { head = new Uint32Array(data); return; }
    const [number, status] = head;
    head = undefined;
    post({ number, status, buffer: data }, [data]);
  };
  next.onclose = () => {
    socket = undefined;
    waiting = [];
    post({ closed: true });
  };
  return next;
}

self.onmessage = ({ data }: MessageEvent<StreamRequest>): void => {
  if ('url' in data) { address = data.url; return; }
  socket ??= connect();
  for (const { number, target } of data.files) {
    const message = `${number} ${target}`;
    if (socket.readyState === WebSocket.OPEN) socket.send(message);
    else waiting.push(message);
  }
};
