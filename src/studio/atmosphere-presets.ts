import {
  atmosphereDefaults, atmospherePresets, type AtmosphereEffect, type AtmospherePreset,
} from '../camera/atmosphere.ts';
import { sceneDuration } from '../camera/animation.ts';
import { resolvedDepth } from '../camera/layer-effects.ts';
import type { CameraSceneConfig } from '../camera/types.ts';
import type { RegionGeometry } from '../camera/atmosphere-region.ts';
import type { AtmosphereRegionSelector } from './atmosphere-region-selector.ts';

const escape = (text: string) => text.replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[char]!);

const starts = {
  'low-mist': { bands: 1, level: .70, density: .67, opacity: .3, coverage: .60, softness: .84, color: '#c5d7d9' },
  'light-drizzle': { count: 90, speed: 580, opacity: .48, angle: 16, streakLength: 25, streakWidth: 1.2, droplets: .07 },
  'fireflies-at-dusk': { count: 14, size: 15, opacity: .86, glow: .72, speed: 16, regionX: .06, regionY: .32, regionWidth: .88, regionHeight: .56 },
  'focus-on-a-layer': { range: .04, falloff: .48, strength: 9 },
} satisfies Record<AtmospherePreset, Partial<AtmosphereEffect>>;

function visibleLayers(scene: CameraSceneConfig) {
  return scene.layers.filter(layer => layer.visible !== false);
}

function startEffect(scene: CameraSceneConfig, key: AtmospherePreset, selected: string[]): AtmosphereEffect {
  const kind = atmospherePresets[key].kind;
  const effect = {
    ...atmosphereDefaults(kind), ...starts[key], id: crypto.randomUUID(),
    kind, preset: key, start: 0, duration: sceneDuration(scene),
  };
  if (key !== 'focus-on-a-layer') return effect;
  const layers = visibleLayers(scene).sort((a, b) => resolvedDepth(scene, a.id) - resolvedDepth(scene, b.id));
  const layer = layers.find(item => selected.includes(item.id)) ?? layers[Math.floor(layers.length / 2)];
  return layer ? { ...effect, focusLayerId: layer.id, focus: resolvedDepth(scene, layer.id) } : effect;
}

type SliderKey = 'opacity' | 'level' | 'angle' | 'glow' | 'strength';
type Slider = { key: SliderKey; label: string; min: number; max: number; scale: number; unit: string };
const percent = (key: SliderKey, label: string, max = 100): Slider => ({ key, label, min: 0, max, scale: 100, unit: '%' });
const sliders: Record<AtmospherePreset, Slider[]> = {
  'low-mist': [percent('opacity', 'Amount', 90), percent('level', 'Height')],
  'light-drizzle': [percent('opacity', 'Amount'), { key: 'angle', label: 'Slant', min: -60, max: 60, scale: 1, unit: '°' }],
  'fireflies-at-dusk': [percent('opacity', 'Amount'), percent('glow', 'Glow')],
  'focus-on-a-layer': [{ key: 'strength', label: 'Background blur', min: 0, max: 16, scale: 1, unit: ' px' }],
};

function effectRegion(effect: AtmosphereEffect): RegionGeometry {
  return {
    x: effect.regionX ?? 0, y: effect.regionY ?? 0,
    width: effect.regionWidth ?? 1, height: effect.regionHeight ?? 1, rotation: effect.regionRotation ?? 0,
  };
}

export function createAtmospherePresetEditor(options: {
  getScene: () => CameraSceneConfig;
  getSceneKey: () => string;
  getTime: () => number;
  seek: (seconds: number) => void;
  getSelection: () => string[];
  preview: (effect?: AtmosphereEffect) => void;
  commit: (scene: CameraSceneConfig) => Promise<void>;
  notify: (message: string) => void;
  regionSelector: AtmosphereRegionSelector;
  render: () => void;
  showInspector: () => void;
  showControls: () => void;
  onPick: () => void;
}) {
  let draft: AtmosphereEffect | undefined;
  let previewing = true;
  let applying = false;
  let priorRegion: { region: RegionGeometry | null } | undefined;

  function refreshPreview() {
    options.preview(previewing ? draft : undefined);
  }

  function syncRegion() {
    if (!priorRegion || !draft) return;
    const region = options.regionSelector.region();
    const { x, y, width, height, rotation } = region ?? { x: 0, y: 0, width: 1, height: 1, rotation: 0 };
    Object.assign(draft, { regionX: x, regionY: y, regionWidth: width, regionHeight: height, regionRotation: rotation });
    refreshPreview();
  }

  function finishPlacement(restore = true) {
    const previous = priorRegion;
    if (!previous) return;
    priorRegion = undefined;
    options.regionSelector.deactivate();
    if (restore) options.regionSelector.setRegion(previous.region);
  }

  function close(restoreRegion = true) {
    finishPlacement(restoreRegion);
    draft = undefined;
    options.preview();
  }

  function open(effect: AtmosphereEffect) {
    close();
    draft = { ...effect };
    previewing = true;
    // A Timeline edit can open at a time outside the effect.
    const time = options.getTime();
    if (time < draft.start || time > draft.start + draft.duration) options.seek(draft.start);
    refreshPreview();
  }

  function renderCatalogue(host: HTMLElement) {
    const hasArtwork = visibleLayers(options.getScene()).length > 0;
    host.innerHTML = `<h3 class="panel-heading">Presets</h3>
      <div class="atmosphere-preset-list">${Object.entries(atmospherePresets).map(([key, recipe]) =>
        `<button class="camera-card atmosphere-preset-card" type="button" data-atmos-preset="${key}"
          aria-pressed="${draft?.preset === key}" ${hasArtwork ? '' : 'disabled'}>
          <b>${recipe.name}</b><span>${recipe.description}</span>
        </button>`).join('')}</div>
      ${hasArtwork ? '' : '<p class="nav-help">Add artwork to preview a preset.</p>'}`;
    host.querySelectorAll<HTMLButtonElement>('[data-atmos-preset]').forEach(button => {
      button.onclick = () => {
        if (applying) return;
        options.onPick();
        open(startEffect(options.getScene(), button.dataset.atmosPreset as AtmospherePreset, options.getSelection()));
        options.render();
        options.showInspector();
      };
    });
  }

  function renderInspector(host: HTMLElement): boolean {
    const effect = draft;
    const key = effect?.preset;
    if (!effect || !key) return false;
    const scene = options.getScene();
    const recipe = atmospherePresets[key];
    const existing = scene.atmosphere?.some(item => item.id === effect.id) ?? false;
    const layers = key === 'focus-on-a-layer' ? visibleLayers(scene) : [];
    const hasDepth = key !== 'focus-on-a-layer' || new Set(layers.map(layer => resolvedDepth(scene, layer.id))).size > 1;
    const wholeScene = effect.start === 0 && effect.duration === sceneDuration(scene);
    const focusLayer = layers.find(layer => layer.id === effect.focusLayerId);
    const values = sliders[key];
    const canPlace = effect.kind === 'rain' || effect.kind === 'fireflies';
    host.innerHTML = `<div class="atmosphere-preset-editor">
      <h3>${recipe.name}</h3>
      ${hasDepth ? '' : '<p class="animation-note">Add visible layers at different depths to preview focus.</p>'}
      <form id="atmos-preset-form">
        ${key === 'focus-on-a-layer' ? `<label class="field">Keep sharp<select id="atmos-preset-layer" required>
          <option value="" ${focusLayer ? '' : 'selected'} disabled>Choose a layer</option>
          ${layers.map(layer => `<option value="${escape(layer.id)}" ${layer === focusLayer ? 'selected' : ''}>${escape(layer.name)}</option>`).join('')}
        </select></label>` : ''}
        ${values.map(({ key: field, label, min, max, scale, unit }) => {
          const value = Math.round((effect[field] ?? 0) * scale);
          return `<div class="atmosphere-preset-adjustment">
            <label for="atmos-preset-${field}">${label}</label><output for="atmos-preset-${field}">${value}${unit}</output>
            <input id="atmos-preset-${field}" type="range" min="${min}" max="${max}" value="${value}" aria-valuetext="${value}${unit}">
          </div>`;
        }).join('')}
        <label class="field">Timing<select id="atmos-preset-timing">
          <option value="" ${wholeScene ? '' : 'selected'} disabled>${effect.start.toFixed(2)}–${(effect.start + effect.duration).toFixed(2)} s</option>
          <option value="whole" ${wholeScene ? 'selected' : ''}>Whole scene</option>
          <option value="playhead">From playhead</option>
        </select></label>
        ${canPlace ? `<div class="atmosphere-preset-placement">
          <button type="button" class="outline" id="atmos-preset-place">Place in frame</button>
          <label class="field">Draw<select id="atmos-preset-draw">
            <option value="">Over artwork</option>
            <option value="background" ${effect.renderPosition === 'background' ? 'selected' : ''}>Behind all artwork</option>
            ${visibleLayers(scene).map(layer => `<option value="layer:${escape(layer.id)}" ${effect.renderPosition === 'behindLayer' && effect.renderBehindLayerId === layer.id ? 'selected' : ''}>Behind ${escape(layer.name)}</option>`).join('')}
          </select></label>
        </div>` : ''}
        <label class="field atmosphere-preset-preview"><input type="checkbox" id="atmos-preset-preview" ${previewing ? 'checked' : ''}> Preview effect</label>
        <div class="row-actions">
          <button type="submit" class="primary-action" ${!hasDepth || applying || (key === 'focus-on-a-layer' && !focusLayer) ? 'disabled' : ''}>${existing ? 'Update preset' : 'Apply preset'}</button>
          <button type="button" id="atmos-preset-cancel">Cancel</button>
        </div>
      </form>
    </div>`;
    const form = host.querySelector<HTMLFormElement>('#atmos-preset-form')!;
    for (const { key: field, scale, unit } of values) {
      const input = form.querySelector<HTMLInputElement>(`#atmos-preset-${field}`)!;
      input.oninput = () => {
        effect[field] = input.valueAsNumber / scale;
        const text = input.value + unit;
        input.setAttribute('aria-valuetext', text);
        form.querySelector<HTMLOutputElement>(`output[for="${input.id}"]`)!.value = text;
        refreshPreview();
      };
    }
    const target = form.querySelector<HTMLSelectElement>('#atmos-preset-layer');
    if (target) target.onchange = () => {
      effect.focusLayerId = target.value;
      effect.focus = resolvedDepth(scene, target.value);
      form.querySelector<HTMLButtonElement>('[type=submit]')!.disabled = !hasDepth;
      refreshPreview();
    };
    const timing = form.querySelector<HTMLSelectElement>('#atmos-preset-timing')!;
    timing.onchange = () => {
      const total = sceneDuration(scene);
      effect.start = timing.value === 'whole' ? 0 : Math.min(options.getTime(), (scene.totalFrames - 1) / scene.fps);
      effect.duration = total - effect.start;
      timing.options[0].text = `${effect.start.toFixed(2)}–${total.toFixed(2)} s`;
      timing.value = effect.start ? '' : 'whole';
      refreshPreview();
    };
    const place = form.querySelector<HTMLButtonElement>('#atmos-preset-place');
    if (place) place.onclick = () => {
      const region = options.regionSelector.region();
      options.regionSelector.setRegion(effectRegion(effect));
      priorRegion = { region };
      options.regionSelector.activate();
      options.render();
      options.showInspector();
    };
    const draw = form.querySelector<HTMLSelectElement>('#atmos-preset-draw');
    if (draw) draw.onchange = () => {
      effect.renderPosition = draw.value.startsWith('layer:') ? 'behindLayer' : draw.value ? 'background' : 'foreground';
      effect.renderBehindLayerId = effect.renderPosition === 'behindLayer' ? draw.value.slice(6) : undefined;
      refreshPreview();
    };
    const preview = form.querySelector<HTMLInputElement>('#atmos-preset-preview')!;
    preview.onchange = () => { previewing = preview.checked; refreshPreview(); };
    form.querySelector<HTMLButtonElement>('#atmos-preset-cancel')!.onclick = () => {
      close();
      options.render();
      options.showControls();
      document.querySelector<HTMLButtonElement>(`[data-atmos-preset="${key}"]`)?.focus({ preventScroll: true });
    };
    form.onsubmit = async event => {
      event.preventDefault();
      if (applying || !hasDepth || (key === 'focus-on-a-layer' && !effect.focusLayerId)) return;
      applying = true;
      const sceneKey = options.getSceneKey();
      const current = options.getScene();
      const effects = current.atmosphere ?? [];
      const saved = { ...effect };
      form.querySelectorAll('button, input, select').forEach(element => element.setAttribute('disabled', ''));
      try {
        await options.commit({
          ...current, atmosphere: existing ? effects.map(item => item.id === saved.id ? saved : item) : [...effects, saved],
        });
        if (draft === effect) options.notify(`${recipe.name} ${existing ? 'updated' : 'applied'}.`);
      } catch (error) {
        options.notify(error instanceof Error ? error.message : String(error));
      } finally {
        applying = false;
        if (draft === effect && sceneKey === options.getSceneKey()) {
          options.render();
          document.querySelector<HTMLButtonElement>('#atmos-preset-form [type=submit]')?.focus({ preventScroll: true });
        }
      }
    };
    return true;
  }

  return { close, finishPlacement, open, renderCatalogue, renderInspector, syncRegion, isPlacing: () => !!priorRegion };
}
