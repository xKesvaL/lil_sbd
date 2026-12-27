import * as mb from "mediabunny";
import { describe, expect, it } from "vite-plus/test";
import { StreamingOutput } from "./streaming-output";

const bytes = (length: number, value: number) => new Uint8Array(length).fill(value);

async function send(output: StreamingOutput, into: Uint8Array) {
  const sent: Array<[number, number]> = [];
  for (let range = output.claim(1024); range; range = output.claim(1024)) {
    sent.push([range.start, range.end]);
    into.set(
      new Uint8Array(await output.slice(range.start, range.end).arrayBuffer()),
      range.start,
    );
  }
  return sent;
}

describe("StreamingOutput", () => {
  it("releases whole blocks early and the rewritten head only once finished", async () => {
    const output = new StreamingOutput(4, 8);
    const received = new Uint8Array(20);
    output.write(0, bytes(12, 1));
    output.write(12, bytes(8, 2));

    expect(await send(output, received)).toEqual([[4, 20]]);

    output.write(0, bytes(4, 9));
    output.finish(20);

    expect(await send(output, received)).toEqual([[0, 4]]);
    expect([...received]).toEqual([...bytes(4, 9), ...bytes(8, 1), ...bytes(8, 2)]);
  });

  it("cannot finish after released bytes were rewritten", () => {
    const output = new StreamingOutput(4, 8);
    output.write(0, bytes(20, 1));
    output.write(6, bytes(2, 9));

    expect(output.canFinish(20)).toBe(false);
  });

  it("cannot finish when the encoder reports a different size", () => {
    const output = new StreamingOutput(4, 8);
    output.write(0, bytes(20, 1));

    expect(output.canFinish(21)).toBe(false);
    expect(() => output.finish(21)).toThrow("incomplete");
  });

  // Same muxer settings as the worker: `raw`/`vault` use false, `direct` reserves the moov.
  it.each([false, "reserve"] as const)(
    "sends exactly the muxed file while the real muxer is writing it (fastStart: %s)",
    async (fastStart) => {
      const packetBytes = 100_000;
      const packetCount = 90;
      const headBytes = 64 * 1024;
      const output = new StreamingOutput(headBytes, 1024 * 1024);
      const file = new Uint8Array(packetBytes * packetCount + 1024 * 1024);
      const received = new Uint8Array(file.length);
      let size = 0;

      const muxer = new mb.Output({
        format: new mb.Mp4OutputFormat({ fastStart }),
        target: new mb.StreamTarget(
          new WritableStream<mb.StreamTargetChunk>({
            write: ({ data, position }) => {
              file.set(data, position);
              size = Math.max(size, position + data.byteLength);
              output.write(position, data);
            },
          }),
        ),
      });
      const video = new mb.EncodedVideoPacketSource("avc");
      muxer.addVideoTrack(video, { maximumPacketCount: packetCount });
      await muxer.start();

      const avcC = [1, 66, 0, 31, 255, 225, 0, 4, 103, 66, 0, 31, 1, 0, 4, 104, 206, 60, 128];
      for (let i = 0; i < packetCount; i++) {
        await video.add(
          new mb.EncodedPacket(bytes(packetBytes, i), i % 30 === 0 ? "key" : "delta", i / 30, 1 / 30),
          {
            decoderConfig: {
              codec: "avc1.42001f",
              codedWidth: 1280,
              codedHeight: 720,
              description: new Uint8Array(avcC),
            },
          },
        );
      }
      const early = await send(output, received);
      expect(early.length).toBeGreaterThan(0);

      await muxer.finalize();
      expect(output.canFinish(size)).toBe(true);
      output.finish(size);
      await send(output, received);

      expect(Buffer.from(received).equals(Buffer.from(file))).toBe(true);
    },
  );
});
