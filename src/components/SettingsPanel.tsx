import { For } from "solid-js";
import { DEPTH_MODELS } from "../lib/models";
import type { OutputFormat } from "../lib/types";

interface Props {
  baseline: number;
  setBaseline: (v: number) => void;
  swapEyes: boolean;
  setSwapEyes: (v: boolean) => void;
  format: OutputFormat;
  setFormat: (v: OutputFormat) => void;
  modelId: string;
  setModelId: (v: string) => void;
  webGpu: boolean | null;
}

const FORMATS: { value: OutputFormat; label: string }[] = [
  { value: "sbs-half", label: "SBS Half" },
  { value: "sbs-full", label: "SBS Full" },
];

export default function SettingsPanel(props: Props) {
  return (
    <section class="pr-panel" aria-labelledby="settings-title">
      <h2 id="settings-title">Convert settings</h2>

      <pr-slider
        label="3D strength"
        unit="px"
        marks="Flat,Subtle,Deep"
        hint="Live: re-warps the stereo pair from the cached depth map."
        min={0}
        max={60}
        value={props.baseline}
        onInput={(e) => props.setBaseline(e.currentTarget.value)}
      />

      <div class="pr-field">
        <span class="pr-label" id="format-label">Output format</span>
        <fieldset class="pr-segmented" aria-labelledby="format-label">
          <For each={FORMATS}>
            {(f) => (
              <label>
                <input
                  type="radio"
                  name="format"
                  checked={props.format === f.value}
                  onChange={() => props.setFormat(f.value)}
                />
                {f.label}
              </label>
            )}
          </For>
        </fieldset>
        <span class="pr-hint">Anaglyph is coming soon.</span>
      </div>

      <label class="pr-switch">
        Swap eyes (cross-eyed)
        <input
          type="checkbox"
          role="switch"
          checked={props.swapEyes}
          onChange={(e) => props.setSwapEyes(e.currentTarget.checked)}
        />
      </label>

      <hr class="pr-divider" />

      <label class="pr-field">
        <span class="pr-label">Depth model</span>
        <select
          class="pr-select"
          value={props.modelId}
          onChange={(e) => props.setModelId(e.currentTarget.value)}
        >
          <For each={DEPTH_MODELS}>
            {(m) => <option value={m.id}>{m.label} ({m.size})</option>}
          </For>
        </select>
        <span class="pr-hint">Downloads once, then runs offline.</span>
      </label>

      <div class="pr-row">
        {props.webGpu === null ? (
          <span class="pr-badge">Checking WebGPU…</span>
        ) : props.webGpu ? (
          <span class="pr-badge" data-tone="success">WebGPU ready</span>
        ) : (
          <span class="pr-badge" data-tone="warning">WebGPU unavailable</span>
        )}
        <span class="pr-hint">Chrome or Edge 113+ recommended</span>
      </div>
    </section>
  );
}
