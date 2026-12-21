import React, { useCallback, useEffect, useState } from 'react';
import { useStore } from '../store';
import {
  installPackage,
  searchPackages,
  uninstallPackage,
  type PackageRow,
  type Trust,
} from '../utils/packages';

const TYPES = ['agent', 'loop', 'recipe', 'humanoid', 'mcp'];

function trustLine(p: PackageRow): string {
  if (p.trust === 'signed') return `signed by key ${p.signer}`;
  if (p.trust === 'unsigned') return 'unsigned';
  return 'signature checked at install';
}

// security-lead-rysh-code 15722 C-1: what the cli does, not reassurance. An unsigned package installs; only a
// broken signature or a change of signer stops it. The verdict is the server's, on the archive being consented to.
function consentVerdict(trust: Trust, signer?: string): string {
  if (trust === 'signed') return `This version is signed by key ${signer}.`;
  if (trust === 'unsigned') return 'This version is unsigned.';
  return 'This version was not checked.';
}

/**
 * Skills catalog tab (SKL): browse the registry and install agents, loops,
 * recipes and humanoids into this workspace. Read-only without control mode;
 * with it, Install asks the server, and when the package wants sensitive access
 * the server's consent text (from the verified archive) is shown before a
 * second, explicit "Install anyway". Descriptions come from the index and are
 * untrusted: rendered as text only. Each row shows the server's signature verdict on the installed bytes as text
 * (SKILL-STORE); a Type filter narrows the loaded rows without a request.
 */
export const PackagesView = React.memo(function PackagesView() {
  const controlEnabled = useStore((s) => s.controlEnabled);
  const [query, setQuery] = useState('');
  const [rows, setRows] = useState<PackageRow[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [consent, setConsent] = useState<{ spec: string; text: string; trust: Trust; signer?: string } | null>(null);
  const [confirm, setConfirm] = useState<{ kind: 'install' | 'uninstall'; target: string } | null>(null);
  const [notice, setNotice] = useState('');
  const [type, setType] = useState('');
  const shown = (rows || []).filter((p) => !type || p.type === type);

  const load = useCallback(async (q: string) => {
    try {
      setRows(await searchPackages(q));
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    void load('');
  }, [load]);

  const install = useCallback(
    async (spec: string, yes: boolean) => {
      setBusy(spec);
      setNotice('');
      setError('');
      setConfirm(null);
      try {
        const out = await installPackage(spec, yes);
        if (out.kind === 'consent') {
          setConsent({ spec: out.spec, text: out.consent, trust: out.trust, signer: out.signer });
          return;
        }
        setConsent(null);
        if (out.kind === 'error') {
          setError(out.error);
          return;
        }
        const i = out.installed;
        setNotice(`Installed ${i.name}@${i.version}${i.next ? ` — next: ${i.next}` : ''}`);
        void load(query);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy('');
      }
    },
    [load, query],
  );

  const uninstall = useCallback(
    async (name: string) => {
      setBusy(name);
      setNotice('');
      setError('');
      setConfirm(null);
      try {
        const err = await uninstallPackage(name);
        if (err) {
          setError(err);
          return;
        }
        setNotice(`Uninstalled ${name}`);
        void load(query);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy('');
      }
    },
    [load, query],
  );

  return (
    <div className="flex flex-col gap-3 text-[12px]">
      <form
        role="search"
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void load(query);
        }}
      >
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search packages"
          className="flex-1 bg-[#1c1c1c] border border-[#444] rounded px-2 py-1 text-[#ddd]"
        />
        <select
          aria-label="Type"
          value={type}
          onChange={(e) => setType(e.target.value)}
          className="bg-[#1c1c1c] border border-[#444] rounded px-1 py-1 text-[#ddd]"
        >
          <option value="">All types</option>
          {TYPES.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>
        <button type="submit" className="px-3 py-1 rounded bg-[#333] text-[#ddd] hover:bg-[#444]">
          Search
        </button>
      </form>

      {!controlEnabled && (
        <div className="text-[#808080]">
          Read-only: start the web server with RYSH_WEB_CONTROL=1 to install or uninstall packages.
        </div>
      )}
      {error && <div className="text-[#ff8787] whitespace-pre-wrap">{error}</div>}
      {notice && <div className="text-[#87ff87]">{notice}</div>}

      {controlEnabled && confirm && (
        <div className="border border-[#00d7d7] rounded p-2 flex items-center gap-2">
          <span className="flex-1 text-[#ddd]">
            {confirm.kind === 'install' ? `Install ${confirm.target} into this workspace?` : `Uninstall ${confirm.target}?`}
          </span>
          <button
            disabled={busy !== ''}
            onClick={() =>
              void (confirm.kind === 'install' ? install(confirm.target, false) : uninstall(confirm.target))
            }
            className="px-3 py-1 rounded bg-[#005f5f] text-[#d7ffff] hover:bg-[#008787] disabled:opacity-50"
          >
            {confirm.kind === 'install' ? 'Confirm install' : 'Confirm uninstall'}
          </button>
          <button onClick={() => setConfirm(null)} className="px-3 py-1 rounded bg-[#333] text-[#ddd]">
            Cancel
          </button>
        </div>
      )}

      {controlEnabled && consent && (
        <div className="border border-[#d7af00] rounded p-2 flex flex-col gap-2">
          <div className="text-[#ffd75f] font-bold">
            {consent.spec} asks for sensitive access. {consentVerdict(consent.trust, consent.signer)} An unsigned
            package still installs; only a broken signature or a change of signer stops it.
          </div>
          {consent.text.trim() ? (
            <pre className="whitespace-pre-wrap text-[#ddd] text-[11px]">{consent.text}</pre>
          ) : (
            <div className="text-[#ff8787]">The server asked for consent but sent no consent details; not installing.</div>
          )}
          <div className="flex gap-2">
            {consent.text.trim() && (
              <button
                disabled={busy !== ''}
                onClick={() => void install(consent.spec, true)}
                className="px-3 py-1 rounded bg-[#5f0000] text-[#ffafaf] hover:bg-[#870000] disabled:opacity-50"
              >
                Install anyway
              </button>
            )}
            <button onClick={() => setConsent(null)} className="px-3 py-1 rounded bg-[#333] text-[#ddd]">
              Cancel
            </button>
          </div>
        </div>
      )}

      {rows === null && !error && <div className="text-[#808080]">Loading the catalog…</div>}
      {rows !== null && rows.length === 0 && <div className="text-[#808080]">No packages match.</div>}
      {rows !== null && rows.length > 0 && shown.length === 0 && (
        <div className="text-[#808080]">No packages of type {type}.</div>
      )}
      <ul className="flex flex-col gap-2">
        {shown.map((p) => (
          <li key={p.name} className="border border-[#333] rounded p-2 flex flex-col gap-1">
            <div className="flex items-center gap-2">
              <span className="text-[#ffffaf] font-mono">{p.name}</span>
              <span className="text-[#808080]">{p.latest}</span>
              <span className="px-1 rounded bg-[#333] text-[#aaa] text-[10px]">{p.type}</span>
              {p.installed && (
                <span className="px-1 rounded bg-[#005f00] text-[#87ff87] text-[10px]">installed {p.installed}</span>
              )}
              <span className="flex-1" />
              {controlEnabled && !p.installed && (
                <button
                  disabled={busy !== ''}
                  onClick={() => setConfirm({ kind: 'install', target: p.latest ? `${p.name}@${p.latest}` : p.name })}
                  className="px-2 py-0.5 rounded bg-[#005f5f] text-[#d7ffff] hover:bg-[#008787] disabled:opacity-50"
                >
                  Install
                </button>
              )}
              {controlEnabled && p.installed && (
                <button
                  disabled={busy !== ''}
                  onClick={() => setConfirm({ kind: 'uninstall', target: p.name })}
                  className="px-2 py-0.5 rounded bg-[#333] text-[#ddd] hover:bg-[#444] disabled:opacity-50"
                >
                  Uninstall
                </button>
              )}
            </div>
            <div className="text-[#808080] text-[11px]">{trustLine(p)}</div>
            {p.description && <div className="text-[#bbb]">{p.description}</div>}
          </li>
        ))}
      </ul>
    </div>
  );
});
