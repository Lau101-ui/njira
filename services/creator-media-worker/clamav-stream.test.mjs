import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { writeClamAvChunk } from "./clamav-stream.mjs";

test("waits for drain after a backpressured write without retrying or dropping bytes", async () => {
  class FakeSocket extends EventEmitter {
    writes = [];
    write(chunk) {
      this.writes.push(Buffer.from(chunk));
      setImmediate(() => this.emit("drain"));
      return false;
    }
  }
  const socket = new FakeSocket();
  const payload = Buffer.from("media-data");
  await writeClamAvChunk(socket, payload);
  assert.equal(socket.writes.length, 1);
  assert.deepEqual(socket.writes[0], payload);
});

test("does not wait for drain when the socket accepts the write", async () => {
  class FakeSocket extends EventEmitter {
    writes = [];
    write(chunk) {
      this.writes.push(Buffer.from(chunk));
      return true;
    }
  }
  const socket = new FakeSocket();
  await writeClamAvChunk(socket, Buffer.from("ok"));
  assert.equal(socket.writes.length, 1);
});
