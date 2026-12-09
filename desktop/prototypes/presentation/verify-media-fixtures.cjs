const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");

async function generate(folder, executablePath, mpeg4) {
  const browser = await chromium.launch({
    executablePath,
    ...(mpeg4 ? { args: ["--autoplay-policy=no-user-gesture-required"] } : {}),
  });
  try {
    const page = await browser.newPage();
    const bytes = await page.evaluate(async () => {
      const canvas = document.createElement("canvas");
      canvas.width = 180;
      canvas.height = 320;
      const context = canvas.getContext("2d");
      const stream = canvas.captureStream(24);
      const recorder = new MediaRecorder(stream, {
        mimeType: "video/mp4;codecs=avc1.42001E",
      });
      const data = [];
      const stopped = new Promise((resolve, reject) => {
        recorder.onstop = resolve;
        recorder.onerror = reject;
      });
      recorder.ondataavailable = (event) => data.push(event.data);
      recorder.start();
      let frame = 0;
      const draw = () => {
        context.fillStyle = "#253d5b";
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.fillStyle = "#ffcf65";
        context.fillRect((frame++ * 7) % 140, 100, 40, 70);
      };
      draw();
      const timer = setInterval(draw, 40);
      await new Promise((resolve) => setTimeout(resolve, 2200));
      clearInterval(timer);
      recorder.stop();
      await stopped;
      return Array.from(new Uint8Array(await new Blob(data).arrayBuffer()));
    });
    fs.writeFileSync(path.join(folder, "sample.mp4"), Buffer.from(bytes));
    if (mpeg4) {
      fs.writeFileSync(path.join(folder, "sample.m4v"), Buffer.from(bytes));
      const audio = await page.evaluate(async () => {
        const context = new AudioContext();
        const source = context.createOscillator();
        const destination = context.createMediaStreamDestination();
        const gain = context.createGain();
        gain.gain.value = 0.04;
        source.connect(gain).connect(destination);
        source.start();
        const recorder = new MediaRecorder(destination.stream, {
          mimeType: "audio/mp4;codecs=mp4a.40.2",
        });
        const chunks = [];
        recorder.ondataavailable = (event) => chunks.push(event.data);
        const stopped = new Promise((resolve, reject) => {
          recorder.onstop = resolve;
          recorder.onerror = reject;
        });
        recorder.start();
        await new Promise((resolve) => setTimeout(resolve, 2800));
        recorder.stop();
        await stopped;
        await context.close();
        return Array.from(new Uint8Array(await new Blob(chunks).arrayBuffer()));
      });
      fs.writeFileSync(path.join(folder, "sample.m4a"), Buffer.from(audio));
      fs.writeFileSync(
        path.join(folder, "video-renamed.m4a"),
        Buffer.from(bytes),
      );
    }
  } finally {
    await browser.close();
  }
  const rate = 16000;
  const length = rate * 3;
  const audio = Buffer.alloc(44 + length * 2);
  audio.write("RIFF");
  audio.writeUInt32LE(audio.length - 8, 4);
  audio.write("WAVEfmt ", 8);
  audio.writeUInt32LE(16, 16);
  audio.writeUInt16LE(1, 20);
  audio.writeUInt16LE(1, 22);
  audio.writeUInt32LE(rate, 24);
  audio.writeUInt32LE(rate * 2, 28);
  audio.writeUInt16LE(2, 32);
  audio.writeUInt16LE(16, 34);
  audio.write("data", 36);
  audio.writeUInt32LE(length * 2, 40);
  for (let i = 0; i < length; i++)
    audio.writeInt16LE(
      Math.round(1200 * Math.sin((2 * Math.PI * 440 * i) / rate)),
      44 + i * 2,
    );
  fs.writeFileSync(path.join(folder, "sample.wav"), audio);
  const replacement = Buffer.from(audio.subarray(0, 44 + rate * 4));
  replacement.writeUInt32LE(replacement.length - 8, 4);
  replacement.writeUInt32LE(replacement.length - 44, 40);
  fs.writeFileSync(path.join(folder, "replacement.wav"), replacement);
}

generate(process.argv[2], process.argv[3], process.argv[4] === "mpeg4").catch(
  (error) => {
    console.error(error);
    process.exitCode = 1;
  },
);
