import { createEffect, createSignal, onMount, Show } from "solid-js";
import { Download, Film, Image as ImageIcon, RotateCcw, TriangleAlert, Wand2 } from "lucide-solid";
import SettingsPanel from "./components/SettingsPanel";
import { checkWebGpuSupport, DEPTH_MODELS } from "./lib/models";
import type { DepthResult } from "./lib/depth";
import {
  canvasToPngBlob,
  drawDepthMap,
  imageToCanvas,
  loadFileAsImage,
  loadUrlAsImage,
  renderSbsFromDepth,
} from "./lib/sbs";
import type { OutputFormat, PipelineStatus } from "./lib/types";
import type { VideoCodec, VideoContainer, VideoMeta } from "./lib/video";

const SAMPLE_URL = "https://picsum.photos/seed/depthsbs-3d/1280/800";

const fmtMs = (ms: number) => (ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`);
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

export default function App() {
  const [sourceImg, setSourceImg] = createSignal<HTMLImageElement | null>(null);
  const [sourceUrl, setSourceUrl] = createSignal<string>("");
  const [sourceName, setSourceName] = createSignal<string>("sample.jpg");
  const [depth, setDepth] = createSignal<DepthResult | null>(null);

  const [baseline, setBaseline] = createSignal(28);
  const [swapEyes, setSwapEyes] = createSignal(false);
  const [format, setFormat] = createSignal<OutputFormat>("sbs-half");
  const [modelId, setModelId] = createSignal(DEPTH_MODELS[0].id);

  const [webGpu, setWebGpu] = createSignal<boolean | null>(null);
  const [usedDevice, setUsedDevice] = createSignal<"webgpu" | "wasm" | null>(null);
  const [status, setStatus] = createSignal<PipelineStatus>("idle");
  const [progress, setProgress] = createSignal<number | null>(null);
  const [depthMs, setDepthMs] = createSignal<number | null>(null);
  const [sbsMs, setSbsMs] = createSignal<number | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [loadingSample, setLoadingSample] = createSignal(false);

  // Video → SBS state (image path above stays untouched).
  const [mediaKind, setMediaKind] = createSignal<"image" | "video">("image");
  const [videoUrl, setVideoUrl] = createSignal<string>("");
  const [videoName, setVideoName] = createSignal<string>("");
  const [videoMeta, setVideoMeta] = createSignal<VideoMeta | null>(null);
  const [container, setContainer] = createSignal<VideoContainer>("mp4");
  const [codec, setCodec] = createSignal<VideoCodec>("x264");
  const [vBusy, setVBusy] = createSignal(false);
  const [vStage, setVStage] = createSignal<string | null>(null);
  const [vFrac, setVFrac] = createSignal<number | null>(null);
  const [videoOutUrl, setVideoOutUrl] = createSignal<string | null>(null);

  let depthCanvasRef: HTMLCanvasElement | undefined;
  let sbsCanvasRef: HTMLCanvasElement | undefined;
  let lastObjectUrl: string | null = null;
  // Full-res pixel source for depth + warp (avoids re-decoding / taint issues).
  let srcCanvas: HTMLCanvasElement | null = null;
  let srcPixels: ImageData | null = null;

  onMount(() => {
    checkWebGpuSupport().then(setWebGpu);
  });

  const setSource = (img: HTMLImageElement, previewUrl: string, name: string) => {
    setSourceImg(img);
    setSourceUrl(previewUrl);
    setSourceName(name);
    setDepth(null);
    srcCanvas = imageToCanvas(img);
    srcPixels = srcCanvas.getContext("2d")!.getImageData(0, 0, srcCanvas.width, srcCanvas.height);
    setError(null);
    setStatus("idle");
    setProgress(null);
    setDepthMs(null);
    setSbsMs(null);
  };

  const handleFile = async (f: File) => {
    try {
      setError(null);
      if (f.type.startsWith("video/")) {
        await handleVideoFile(f);
        return;
      }
      const img = await loadFileAsImage(f);
      if (lastObjectUrl) URL.revokeObjectURL(lastObjectUrl);
      const url = URL.createObjectURL(f);
      lastObjectUrl = url;
      clearVideo();
      setMediaKind("image");
      setSource(img, url, f.name);
    } catch (e) {
      setError(`Could not load file: ${errMsg(e)}`);
    }
  };

  const clearVideo = () => {
    const out = videoOutUrl();
    if (out) URL.revokeObjectURL(out);
    // NB: videoUrl() object URLs are revoked on replace/reset, not here,
    // so the <video> preview keeps working after selection.
    setVideoUrl("");
    setVideoName("");
    setVideoMeta(null);
    setVStage(null);
    setVFrac(null);
    setVideoOutUrl(null);
  };

  const handleVideoFile = async (f: File) => {
    const { probeVideoObjectUrl } = await import("./lib/video");
    if (lastObjectUrl) URL.revokeObjectURL(lastObjectUrl);
    const url = URL.createObjectURL(f);
    lastObjectUrl = url;
    const meta = await probeVideoObjectUrl(url);
    clearVideo();
    setMediaKind("video");
    setVideoUrl(url);
    setVideoName(f.name);
    setVideoMeta({ url, ...meta });
    setStatus("idle");
  };

  const handleSample = async () => {
    try {
      setLoadingSample(true);
      setError(null);
      const img = await loadUrlAsImage(SAMPLE_URL);
      setSource(img, img.src, "sample.jpg");
    } catch (e) {
      setError(`Could not load sample: ${errMsg(e)}`);
    } finally {
      setLoadingSample(false);
    }
  };

  const handleConvert = async () => {
    const img = sourceImg();
    if (!img || !srcCanvas || !srcPixels) {
      setError("Upload an image first.");
      return;
    }
    const model = DEPTH_MODELS.find((m) => m.id === modelId()) ?? DEPTH_MODELS[0];
    try {
      setError(null);
      setDepth(null);
      setDepthMs(null);
      setSbsMs(null);

      // 1. Load (or reuse cached) depth model — WebGPU first, WASM fallback.
      // Lazy import: keeps transformers.js + onnxruntime out of first paint.
      setStatus("loading-model");
      setProgress(0);
      const { getDepthEstimator, estimateDepth } = await import("./lib/depth");
      const devices: ("webgpu" | "wasm")[] = webGpu() ? ["webgpu", "wasm"] : ["wasm"];
      let estimator = null;
      let loadErr: unknown = null;
      for (const dev of devices) {
        try {
          estimator = await getDepthEstimator(model, dev, setProgress);
          setUsedDevice(dev);
          loadErr = null;
          break;
        } catch (e) {
          loadErr = e;
        }
      }
      if (!estimator) {
        throw new Error(`Could not load the depth model (tried ${devices.join(", ")}): ${errMsg(loadErr)}`);
      }

      // 2. Depth inference. First attempt can fail transiently on session
      // init (GPU warmup) while a retry succeeds — retry once, then surface.
      setStatus("estimating-depth");
      setProgress(null);
      const t0 = performance.now();
      let result: DepthResult;
      try {
        result = await estimateDepth(estimator, srcCanvas);
      } catch (firstErr) {
        console.warn("[depthsbs] depth inference failed once, retrying", firstErr);
        try {
          result = await estimateDepth(estimator, srcCanvas);
        } catch {
          throw new Error(`Depth inference failed: ${errMsg(firstErr)}`);
        }
      }
      setDepthMs(performance.now() - t0);
      setDepth(result);
      if (depthCanvasRef) drawDepthMap(result.gray, result.width, result.height, depthCanvasRef);

      // 3. Stereo warp + compose.
      setStatus("rendering");
      if (!sbsCanvasRef || !srcPixels) throw new Error("Stereo warp failed: preview canvas missing.");
      const t1 = performance.now();
      renderSbsFromDepth(srcPixels, result.norm, {
        baseline: baseline(),
        swapEyes: swapEyes(),
        format: format(),
      }, sbsCanvasRef);
      setSbsMs(performance.now() - t1);
      setStatus("done");
    } catch (e) {
      console.error("[depthsbs] convert failed", e);
      setStatus("error");
      setError(errMsg(e));
    }
  };

  // Live re-warp from cached depth when stereo settings change — no model re-run.
  createEffect(() => {
    const d = depth();
    if (status() === "done" && d && srcPixels && sbsCanvasRef) {
      try {
        const t = performance.now();
        renderSbsFromDepth(srcPixels, d.norm, {
          baseline: baseline(),
          swapEyes: swapEyes(),
          format: format(),
        }, sbsCanvasRef);
        setSbsMs(performance.now() - t);
      } catch {
        /* keep last good frame */
      }
    }
  });

  const handleDownload = async () => {
    if (!sbsCanvasRef || status() !== "done") return;
    try {
      const blob = await canvasToPngBlob(sbsCanvasRef);
      const url = URL.createObjectURL(blob);
      const base = sourceName().replace(/\.[a-z]+$/i, "") || "image";
      const a = document.createElement("a");
      a.href = url;
      a.download = `${base}.${format()}.3d.png`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30_000);
    } catch (e) {
      console.error("[depthsbs] export failed", e);
      setError(`Export failed: ${errMsg(e)}`);
    }
  };

  const handleReset = () => {
    setSourceImg(null);
    setSourceUrl("");
    setDepth(null);
    srcCanvas = null;
    srcPixels = null;
    clearVideo();
    setMediaKind("image");
    setStatus("idle");
    setProgress(null);
    setDepthMs(null);
    setSbsMs(null);
    setError(null);
  };

  // Video → SBS: sample frames, depth + warp each, encode via ffmpeg.wasm.
  // ponytail: even sampling, ≤480 frames @ 30fps, ≤512px wide, silent output;
  // raise caps / keep audio when quality demands it.
  const handleConvertVideo = async () => {
    const meta = videoMeta();
    const url = videoUrl();
    if (!meta || !url || vBusy()) return;
    const model = DEPTH_MODELS.find((m) => m.id === modelId()) ?? DEPTH_MODELS[0];
    setVBusy(true);
    setError(null);
    const out = videoOutUrl();
    if (out) URL.revokeObjectURL(out);
    setVideoOutUrl(null);
    try {
      const { getDepthEstimator, estimateDepth } = await import("./lib/depth");
      const { sampleVideoFrames, canvasToJpegBytes, encodeFramesToVideo } = await import("./lib/video");

      setVStage("Loading depth model");
      setVFrac(null);
      const devices: ("webgpu" | "wasm")[] = webGpu() ? ["webgpu", "wasm"] : ["wasm"];
      let estimator = null;
      let loadErr: unknown = null;
      for (const dev of devices) {
        try {
          estimator = await getDepthEstimator(model, dev, (f) => {
            if (Number.isFinite(f)) setVFrac(f * 0.1);
          });
          setUsedDevice(dev);
          loadErr = null;
          break;
        } catch (e) {
          loadErr = e;
        }
      }
      if (!estimator) throw new Error(`Could not load the depth model: ${errMsg(loadErr)}`);

      setVStage("Sampling frames");
      const { frames, fps } = await sampleVideoFrames(url);
      const sbsCanvas = document.createElement("canvas");
      const jpgs: Uint8Array[] = [];
      for (let i = 0; i < frames.length; i++) {
        setVStage(`Depth + SBS · frame ${i + 1}/${frames.length}`);
        setVFrac(0.1 + (0.7 * i) / frames.length);
        const fc = frames[i];
        const pixels = fc.getContext("2d")!.getImageData(0, 0, fc.width, fc.height);
        const depthRes = await estimateDepth(estimator, fc);
        renderSbsFromDepth(pixels, depthRes.norm, {
          baseline: baseline(),
          swapEyes: swapEyes(),
          format: format(),
        }, sbsCanvas);
        if (i === 0 && sbsCanvasRef) {
          sbsCanvasRef.width = sbsCanvas.width;
          sbsCanvasRef.height = sbsCanvas.height;
          sbsCanvasRef.getContext("2d")!.drawImage(sbsCanvas, 0, 0);
        }
        jpgs.push(await canvasToJpegBytes(sbsCanvas));
      }

      setVStage(`Encoding ${container().toUpperCase()} · ${codec()} (ffmpeg.wasm, slow)`);
      setVFrac(0.85);
      const blob = await encodeFramesToVideo(jpgs, fps, container(), codec(), (msg) => {
        if (/x265|error|failed/i.test(msg)) console.warn("[depthsbs] ffmpeg:", msg);
      });
      setVFrac(1);
      setVideoOutUrl(URL.createObjectURL(blob));
      setVStage("Done");
    } catch (e) {
      console.error("[depthsbs] video convert failed", e);
      setError(errMsg(e));
      setVStage("Failed");
    } finally {
      setVBusy(false);
    }
  };

  const busy = () => status() === "loading-model" || status() === "estimating-depth" || status() === "rendering";
  const statusLabel = () => {
    switch (status()) {
      case "loading-model": return Number.isFinite(progress()) ? `Downloading model · ${Math.round(progress()! * 100)}%` : "Loading model";
      case "estimating-depth": return "Estimating depth";
      case "rendering": return "Warping stereo pair";
      case "done": return "Done";
      case "error": return "Failed";
      default: return "Idle";
    }
  };

  const isVideo = () => mediaKind() === "video";
  const working = () => busy() || vBusy();
  const hasSource = () => (isVideo() ? !!videoMeta() : !!sourceImg());
  const isDone = () => (isVideo() ? !!videoOutUrl() : status() === "done");

  const panelLabel = () => (isVideo() ? (vStage() ?? (videoMeta() ? "Video ready" : "Idle")) : statusLabel());
  const panelTone = () => {
    if (working()) return "busy";
    if (isVideo() ? vStage() === "Failed" : status() === "error") return "danger";
    return isDone() ? "success" : "neutral";
  };
  const fraction = () => (isVideo() ? vFrac() : progress());

  return (
    <>
      <pr-header name="DepthSBS">
        <a class="pr-link" href="https://huggingface.co/onnx-community/depth-anything-v2-small">
          HF model
        </a>
      </pr-header>

      <main class="pr-container">
        <div class="pr-intro">
          <h1>Turn 2D photos & video into 3D SBS</h1>
          <p>
            Depth is estimated on your device, with no uploads and no queue. Export side-by-side
            PNG, MP4 or MKV for VR headsets and 3D TVs.
          </p>
          <ol class="pr-steps steps">
            <li data-state={hasSource() ? "done" : undefined} aria-current={hasSource() ? undefined : "step"}>
              Upload
            </li>
            <li
              data-state={isDone() ? "done" : undefined}
              aria-current={hasSource() && !isDone() ? "step" : undefined}
            >
              Depth + SBS
            </li>
            <li aria-current={isDone() ? "step" : undefined}>Export</li>
          </ol>
        </div>

        <div class="pr-workspace">
          <div class="pr-stack">
            <pr-dropzone
              accept="image/png,image/jpeg,image/webp,video/*"
              label={hasSource() ? "Drop a new file to replace" : "Drop an image or video, or click to browse"}
              hint="JPG, PNG, WebP, MP4 or MKV. Stays on your device."
              paste
              on:pr-files={(e) => handleFile(e.detail[0])}
            >
              <button
                type="button"
                class="pr-button pr-button--sm"
                onClick={handleSample}
                disabled={loadingSample()}
                aria-busy={loadingSample()}
              >
                {loadingSample() ? "Loading sample…" : "Try a sample photo"}
              </button>
            </pr-dropzone>

            {/* Media toggle — reflects what was dropped */}
            <fieldset class="pr-segmented" aria-label="Media">
              <label>
                <input
                  type="radio"
                  name="media"
                  checked={!isVideo()}
                  onChange={() => setMediaKind("image")}
                />
                <ImageIcon size={14} /> Photo
              </label>
              <label>
                <input
                  type="radio"
                  name="media"
                  checked={isVideo()}
                  onChange={() => setMediaKind("video")}
                />
                <Film size={14} /> Video
              </label>
            </fieldset>

            <SettingsPanel
              baseline={baseline()}
              setBaseline={setBaseline}
              swapEyes={swapEyes()}
              setSwapEyes={setSwapEyes}
              format={format()}
              setFormat={setFormat}
              modelId={modelId()}
              setModelId={(v) => { setModelId(v); setStatus("idle"); }}
              webGpu={webGpu()}
            />

            <Show when={isVideo()}>
              <section class="pr-panel" aria-labelledby="video-title">
                <h2 id="video-title">Video output</h2>
                <label class="pr-field">
                  <span class="pr-label">Container</span>
                  <select
                    class="pr-select"
                    value={container()}
                    onChange={(e) => setContainer(e.currentTarget.value as VideoContainer)}
                  >
                    <option value="mp4">MP4</option>
                    <option value="mkv">MKV</option>
                  </select>
                </label>
                <label class="pr-field">
                  <span class="pr-label">Codec</span>
                  <select
                    class="pr-select"
                    value={codec()}
                    onChange={(e) => setCodec(e.currentTarget.value as VideoCodec)}
                  >
                    <option value="x264">x264 (fast)</option>
                    <option value="x265">x265 (slow)</option>
                  </select>
                  <span class="pr-hint">
                    30 fps, up to 480 frames, up to 512px wide, no sound. x265 is 5–10× slower.
                  </span>
                </label>
              </section>
            </Show>

            <button
              type="button"
              class="pr-button pr-button--primary pr-button--block"
              onClick={() => (isVideo() ? handleConvertVideo() : handleConvert())}
              disabled={!hasSource() || working()}
              aria-busy={working()}
            >
              <Wand2 size={16} />
              {isVideo() ? "Convert video to 3D" : status() === "done" ? "Re-run depth" : "Convert to 3D"}
            </button>
            <button
              type="button"
              class="pr-button pr-button--ghost pr-button--sm"
              onClick={handleReset}
              disabled={!sourceImg() && !videoMeta()}
            >
              <RotateCcw size={14} /> Reset
            </button>
          </div>

          <div class="pr-stack">
            <Show when={error()}>
              <div role="alert" class="pr-alert" data-tone="danger">
                <TriangleAlert size={16} />
                <span>{error()}</span>
                <button
                  type="button"
                  class="pr-button pr-button--ghost pr-button--sm"
                  onClick={() => setError(null)}
                >
                  Dismiss
                </button>
              </div>
            </Show>

            <section class="pr-panel" aria-label="Result">
              <div class="pr-row pr-row--between">
                <span class="pr-status" role="status" data-tone={panelTone()}>{panelLabel()}</span>
                <div class="pr-meta">
                  <Show when={usedDevice()}>
                    <span>{usedDevice() === "webgpu" ? "WebGPU" : "WASM"}</span>
                  </Show>
                  <Show when={!isVideo() && depthMs() != null}>
                    <span>Depth {fmtMs(depthMs()!)}</span>
                  </Show>
                  <Show when={!isVideo() && sbsMs() != null}>
                    <span>SBS {fmtMs(sbsMs()!)}</span>
                  </Show>
                  <Show when={!isVideo() && sourceImg()}>
                    {(img) => <span>{img().naturalWidth} × {img().naturalHeight}</span>}
                  </Show>
                  <Show when={isVideo() && videoMeta()}>
                    {(meta) => <span>{Math.round(meta().duration)}s, {meta().width} × {meta().height}</span>}
                  </Show>
                </div>
              </div>

              <Show when={working()}>
                {/* No `value` prop at all while unknown: Solid assigns `node.value = undefined`
                    (= NaN, throws) if the prop exists with `undefined`. */}
                <Show
                  when={Number.isFinite(fraction())}
                  fallback={<progress class="pr-progress" max="100" aria-label={panelLabel()} />}
                >
                  <progress
                    class="pr-progress"
                    value={Math.round(fraction()! * 100)}
                    max="100"
                    aria-label={panelLabel()}
                  />
                </Show>
              </Show>

              <Show when={isVideo()}>
                <Show
                  when={videoMeta()}
                  fallback={
                    <div class="pr-empty">
                      <Film size={24} />
                      <strong>No video yet</strong>
                      <p>
                        Drop an MP4, MKV or WebM. Frames are sampled, depth-warped and encoded to
                        SBS {container().toUpperCase()} ({codec()}).
                      </p>
                    </div>
                  }
                >
                  <div class="pr-grid">
                    <figure class="pr-figure">
                      <figcaption>Input video</figcaption>
                      <video src={videoUrl()} controls muted playsinline class="pr-media" />
                      <span class="pr-hint">{videoName()}</span>
                    </figure>
                    <figure class="pr-figure">
                      <figcaption>3D SBS preview (first frame)</figcaption>
                      <canvas ref={sbsCanvasRef} class="pr-media" />
                    </figure>
                  </div>
                  <Show when={videoOutUrl()}>
                    {(url) => (
                      <figure class="pr-figure">
                        <figcaption>
                          3D SBS output, {container().toUpperCase()} {codec()}
                          <a
                            class="pr-button pr-button--sm"
                            href={url()}
                            download={`${videoName().replace(/\.[a-z0-9]+$/i, "") || "video"}.sbs-${format()}.${container()}`}
                          >
                            <Download size={14} /> Download {container().toUpperCase()}
                          </a>
                        </figcaption>
                        <video src={url()} controls playsinline class="pr-media" />
                      </figure>
                    )}
                  </Show>
                </Show>
              </Show>

              <Show when={!isVideo()}>
                <Show
                  when={sourceImg()}
                  fallback={
                    <div class="pr-empty">
                      <ImageIcon size={24} />
                      <strong>No image yet</strong>
                      <p>Upload a photo or try the sample. Input, depth map and SBS appear here.</p>
                    </div>
                  }
                >
                  <div class="pr-grid">
                    <figure class="pr-figure">
                      <figcaption>Input</figcaption>
                      <pr-zoom label="View input full size">
                        <img src={sourceUrl()} alt="Input 2D" class="pr-media" />
                      </pr-zoom>
                    </figure>
                    <figure class="pr-figure">
                      <figcaption>Depth map</figcaption>
                      <Show
                        when={depth()}
                        fallback={
                          <div class="pr-empty">
                            <p>{busy() ? statusLabel() : "Run Convert to 3D to generate depth."}</p>
                          </div>
                        }
                      >
                        <pr-zoom label="View depth map full size">
                          <canvas ref={depthCanvasRef} class="pr-media" />
                        </pr-zoom>
                      </Show>
                    </figure>
                  </div>

                  <figure class="pr-figure">
                    <figcaption>
                      3D SBS
                      <button
                        type="button"
                        class="pr-button pr-button--sm"
                        onClick={handleDownload}
                        disabled={status() !== "done"}
                      >
                        <Download size={14} /> Download PNG
                      </button>
                    </figcaption>
                    <pr-zoom label="View 3D SBS full size">
                      <canvas ref={sbsCanvasRef} class="pr-media" />
                    </pr-zoom>
                    <span class="pr-hint">
                      {format() === "sbs-half"
                        ? "Half-SBS suits headsets and YouTube 3D."
                        : "Full-SBS keeps full quality at double width."}
                    </span>
                  </figure>
                </Show>
              </Show>
            </section>
          </div>
        </div>

        <dl class="pr-list about">
          <div>
            <dt>Images</dt>
            <dd>JPG, PNG or WebP to depth and SBS Half or Full, with eye swap and strength.</dd>
          </div>
          <div>
            <dt>Depth</dt>
            <dd>Depth Anything V2 Small on WebGPU, q4 quantized, with a WASM fallback.</dd>
          </div>
          <div>
            <dt>Video</dt>
            <dd>MP4 or MKV in, SBS MP4 or MKV out. x264 or x265, 30 fps, silent.</dd>
          </div>
        </dl>
      </main>

      <pr-footer source="https://github.com/lawRathod/funnel">No tracking, no uploads.</pr-footer>
    </>
  );
}
