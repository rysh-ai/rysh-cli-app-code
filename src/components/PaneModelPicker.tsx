// C5-REMOTE W3 (phone): pick the pane's model from the session's own list (snapshot llm_models, names only).
// The pick is the same line the desktop types, `##pane model <provider>/<name>` in rysh mode, so the daemon's
// own command checks it. Only listed, enabled entries with plain names can be sent: nothing typed reaches the line.
import type { LLMModelEntry, PaneSnapshot } from '../types';
import { sendCommand } from '../utils/commands';

const PROVIDER = /^[A-Za-z0-9_-]{1,64}$/;
const NAME = /^[A-Za-z0-9._:-]{1,128}$/;

export const pickable = (models: readonly LLMModelEntry[] | undefined) =>
  (models ?? []).filter((m) => !m.disabled && PROVIDER.test(m.provider) && NAME.test(m.name));

export function PaneModelPicker({ pane, models }: { pane: PaneSnapshot; models?: readonly LLMModelEntry[] }) {
  const list = pickable(models);
  if (list.length === 0) return null;
  const current = pane.model_ref ?? '';
  const listed = list.some((m) => `${m.provider}/${m.name}` === current);
  const label = current || pane.model || 'Default';
  return (
    <label className="flex items-center gap-2 px-2 py-1 text-[13px] border-b border-[#333]">
      <span className="text-[#999]">Model</span>
      <select
        aria-label="Model for this pane"
        value={listed ? current : ''}
        onChange={(e) => {
          const m = list.find((x) => `${x.provider}/${x.name}` === e.target.value);
          if (m) sendCommand('submit_input', { text: `##pane model ${m.provider}/${m.name}`, mode: 'rysh', pane_id: pane.id });
        }}
        className="flex-1 min-w-0 bg-[#252526] border border-[#555] rounded px-1 py-0.5 text-[16px]"
      >
        {!listed && <option value="">{label}</option>}
        {list.map((m) => (
          <option key={`${m.provider}/${m.name}`} value={`${m.provider}/${m.name}`}>{`${m.provider}/${m.name}`}</option>
        ))}
      </select>
    </label>
  );
}
