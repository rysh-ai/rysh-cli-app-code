import { useEffect, useMemo, useState } from 'react';
import { getArtifact, listArtifacts, type ArtifactDoc, type ArtifactEntry } from '../utils/artifactApi';
import { buildArtifactSrcdoc, isArtifactName } from '../utils/artifactDoc';
import { useIsMobileUI } from '../mobileUIContext';
import { ArtifactPublish } from './ArtifactPublish';
import { McpAppsSection } from './McpAppsSection';

// E7-ART viewer (out/e7-art-design.md; security-lead ledger 488). A pane's HTML artifacts, listed by name, one
// rendered at a time. The artifact's html goes ONLY into the iframe srcdoc (ART-4): names are text nodes, and
// nothing here uses innerHTML or dangerouslySetInnerHTML.
// MCP-APPS (T3-REST G6): the panel's second view lists the connected MCP servers' apps (McpAppsSection). An app
// renders in its own frame type (McpAppFrame, sandbox="allow-scripts"), never in the artifact frame below, which
// stays sandbox="" (claims row CW-CL-4a).

export function ArtifactPanel({
  paneId,
  name,
  requestSeq = 0,
  onClose,
}: {
  paneId: string;
  /** The artifact to show (artifact_open or a caller); an invalid name is ignored. */
  name?: string | null;
  /** Bumped on every open request, so asking again for the same name re-selects it. */
  requestSeq?: number;
  onClose?: () => void;
}) {
  const mobile = useIsMobileUI();
  const [list, setList] = useState<ArtifactEntry[] | null>(null);
  const [selected, setSelected] = useState<string | null>(isArtifactName(name) ? name : null);
  const [doc, setDoc] = useState<ArtifactDoc | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<'artifacts' | 'apps'>('artifacts');

  // A new request from outside (artifact_open) selects that artifact; an invalid one is ignored.
  useEffect(() => {
    if (isArtifactName(name)) {
      setSelected(name);
      setTab('artifacts');
    }
  }, [name, requestSeq]);

  useEffect(() => {
    let live = true;
    listArtifacts(paneId).then(
      (l) => live && setList(l),
      (e: unknown) => live && setError(e instanceof Error ? e.message : String(e))
    );
    return () => {
      live = false;
    };
  }, [paneId]);

  useEffect(() => {
    setDoc(null);
    if (!selected) return;
    let live = true;
    setError(null);
    getArtifact(paneId, selected).then(
      (d) => {
        // I-5: the reply must be for the name asked for (getArtifact checks; checked again against the selection).
        if (!live) return;
        if (d.name !== selected) setError('the reply is for a different artifact name');
        else setDoc(d);
      },
      (e: unknown) => live && setError(e instanceof Error ? e.message : String(e))
    );
    return () => {
      live = false;
    };
  }, [paneId, selected]);

  const srcdoc = useMemo(() => (doc ? buildArtifactSrcdoc(doc.html) : ''), [doc]);

  return (
    <div
      data-testid="artifact-panel"
      className={`flex h-full min-h-0 flex-col bg-[#1a1a1a] text-[12px] text-[#d0d0d0]${mobile ? ' max-w-full overflow-hidden text-[14px]' : ''}`}
    >
      <div className="flex items-center justify-between border-b border-[#333] px-2 py-1">
        <span className="flex min-w-0 items-center gap-2 truncate">
          {(['artifacts', 'apps'] as const).map((t) => (
            <button
              key={t}
              type="button"
              aria-pressed={tab === t}
              onClick={() => setTab(t)}
              className={`${tab === t ? 'font-bold text-white' : 'text-[#888] hover:text-white'}${mobile ? ' min-h-[44px]' : ''}`}
            >
              {t === 'artifacts' ? 'Artifacts' : 'MCP apps'}
            </button>
          ))}
          {tab === 'artifacts' && selected && <span className="truncate text-[#808080]">{selected}</span>}
        </span>
        {/* CW-N1: publish the selected artifact by link; outside the truncated title so the popover is not clipped. */}
        {tab === 'artifacts' && selected && doc && <ArtifactPublish paneId={paneId} name={selected} />}
        <button
          type="button"
          title="Close artifacts"
          aria-label="Close artifacts"
          onClick={() => onClose?.()}
          className={`px-1 text-[#888] hover:text-white${mobile ? ' min-h-[44px] min-w-[44px] text-[18px]' : ''}`}
        >
          {'×'}
        </button>
      </div>
      {tab === 'apps' && <McpAppsSection />}
      {tab === 'artifacts' && error && (
        <div role="alert" className="bg-[#3a1f00] px-2 py-1 text-[#ffd7af]">
          {error}
        </div>
      )}
      {/* T3-7: on a phone the list stacks above the frame, so the artifact gets the full width. */}
      {tab === 'artifacts' && (
      <div data-testid="artifact-body" className={`flex min-h-0 flex-1${mobile ? ' flex-col' : ''}`}>
        <ul
          className={
            mobile
              ? 'max-h-[30%] w-full shrink-0 overflow-auto border-b border-[#333] py-1 font-mono'
              : 'w-[30%] max-w-[220px] min-w-[100px] shrink-0 overflow-auto border-r border-[#333] py-1 font-mono'
          }
        >
          {list?.map((a) => (
            <li key={a.name}>
              <button
                type="button"
                onClick={() => setSelected(a.name)}
                className={`block w-full truncate px-2 py-px text-left hover:bg-[#2a2a2a] ${a.name === selected ? 'text-white' : 'text-[#bcbcbc]'}${mobile ? ' min-h-[44px]' : ''}`}
              >
                {a.name}
              </button>
            </li>
          ))}
          {list && list.length === 0 && <li className="px-2 text-[#808080]">no artifacts</li>}
        </ul>
        <div className={`min-w-0 flex-1 bg-white${mobile ? ' min-h-0 w-full' : ''}`}>
          {doc && (
            // I-1: sandbox="" EXACTLY — no allow-* token: no scripts, opaque origin, no forms, popups, top navigation,
            // modals or downloads. I-2: the srcdoc carries our CSP first (buildArtifactSrcdoc).
            // ART-3 (closed by T3-7): sandbox="" does not block self-navigation and CSP has no navigate-to, so
            // buildArtifactSrcdoc takes every link target out; the web and phone UI are covered by that alone. The
            // desktop app also keeps the Electron belt (electron/artifactBelt.ts, I-3), which cancels every subframe
            // request of the app window, navigations included.
            <iframe
              key={doc.name}
              sandbox=""
              referrerPolicy="no-referrer"
              srcDoc={srcdoc}
              title={doc.name}
              className="h-full w-full border-0"
            />
          )}
        </div>
      </div>
      )}
    </div>
  );
}
