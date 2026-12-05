// Reads a picked video's length and a poster frame in the browser, before anything is uploaded.

const TIMEOUT_MS = 10_000;
const POSTER_SEC = 1;
const POSTER_MAX_WIDTH = 640;
/** Seeking this far forces browsers to work out the real length of files that report Infinity (some webm). */
const FAR_AHEAD_SEC = 1e101;

export function getVideoMeta(file: File): Promise<{ durationSec: number; posterUrl: string }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement("video");
    let durationSec = NaN;
    let phase: "metadata" | "probing" | "poster" = "metadata";

    const timer = setTimeout(() => fail("Reading this video took too long. Try another file."), TIMEOUT_MS);

    const onMetadata = () => {
      if (Number.isFinite(video.duration) && video.duration > 0) {
        durationSec = video.duration;
        seekToPoster();
      } else {
        phase = "probing";
        video.currentTime = FAR_AHEAD_SEC;
      }
    };

    const onDurationChange = () => {
      if (phase === "probing" && Number.isFinite(video.duration) && video.duration > 0) durationSec = video.duration;
    };

    const onSeeked = () => {
      if (phase === "probing") {
        if (Number.isFinite(durationSec)) seekToPoster();
        else fail("We couldn't read how long this video is. Try another file.");
      } else if (phase === "poster") {
        const posterUrl = drawPoster();
        cleanup();
        resolve({ durationSec, posterUrl });
      }
    };

    const onError = () => fail("We couldn't read this video. Try another file.");

    function seekToPoster() {
      phase = "poster";
      video.currentTime = durationSec >= POSTER_SEC * 2 ? POSTER_SEC : durationSec / 2;
    }

    function drawPoster(): string {
      const scale = video.videoWidth > POSTER_MAX_WIDTH ? POSTER_MAX_WIDTH / video.videoWidth : 1;
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(video.videoWidth * scale);
      canvas.height = Math.round(video.videoHeight * scale);
      const ctx = canvas.getContext("2d");
      if (!ctx) return "";
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL("image/jpeg", 0.8);
    }

    function fail(message: string) {
      cleanup();
      reject(new Error(message));
    }

    function cleanup() {
      clearTimeout(timer);
      video.removeEventListener("loadedmetadata", onMetadata);
      video.removeEventListener("durationchange", onDurationChange);
      video.removeEventListener("seeked", onSeeked);
      video.removeEventListener("error", onError);
      video.removeAttribute("src");
      video.load();
      URL.revokeObjectURL(url);
    }

    video.addEventListener("loadedmetadata", onMetadata);
    video.addEventListener("durationchange", onDurationChange);
    video.addEventListener("seeked", onSeeked);
    video.addEventListener("error", onError);
    video.preload = "metadata";
    video.muted = true;
    // iOS Safari only decodes frames for inline, muted video.
    video.playsInline = true;
    video.src = url;
    video.load();
  });
}
