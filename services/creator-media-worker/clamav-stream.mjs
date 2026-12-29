import { once } from "node:events";

/** Write one ClamAV INSTREAM frame component without dropping bytes on backpressure. */
export async function writeClamAvChunk(socket, chunk) {
  if (!socket.write(chunk)) await once(socket, "drain");
}
