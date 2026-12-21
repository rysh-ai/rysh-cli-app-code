import React, { useCallback, useEffect, useState } from 'react';
import { useStore } from '../store';
import { assignIssue, listIssues, type Issue, type IssueList } from '../utils/issuesApi';

/**
 * Issues tab (ISSUE-BROWSE): the open issues of every connected ticket host, read by the workspace with each
 * trigger's --reply-token. Read-only, except assign-to-rysh: on a GitHub or Forgejo trigger with --assignee, in
 * control mode, it assigns the issue to that login and the host's webhook then fires the trigger
 * (TICKET-ASSIGN). Titles and labels are untrusted text: shown as text, and a link is only an https one.
 */
export const IssuesView = React.memo(function IssuesView() {
  const controlEnabled = useStore((s) => s.controlEnabled);
  const [data, setData] = useState<IssueList | null>(null);
  const [error, setError] = useState('');
  const [sent, setSent] = useState<Record<string, string>>({});

  const load = useCallback(async (refresh = false) => {
    try {
      setData(await listIssues(refresh));
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // A host still reading: ask again shortly (the daemon serves the cache meanwhile).
  const reading = !!data?.hosts.some((h) => h.refreshing);
  useEffect(() => {
    if (!reading) return;
    const timer = setTimeout(() => void load(), 2000);
    return () => clearTimeout(timer);
  }, [reading, data, load]);

  const assign = async (i: Issue, who: string) => {
    const key = `${i.trigger} ${i.ref}`;
    setSent((s) => ({ ...s, [key]: `assigning to ${who}…` }));
    try {
      await assignIssue(i.trigger, i.ref);
    } catch (e) {
      setSent((s) => ({ ...s, [key]: e instanceof Error ? e.message : String(e) }));
    }
  };

  const hosts = new Map((data?.hosts ?? []).map((h) => [h.trigger, h]));
  return (
    <div className="text-[12px] text-[#d4d4d4]">
      <div className="flex items-center mb-3">
        <div className="text-[#8a8a8a] flex-1">
          Open issues of the connected hosts, read by this workspace&apos;s ticket triggers.
        </div>
        <button
          type="button"
          onClick={() => void load(true)}
          className="px-2 py-0.5 rounded border border-[#3c3c3c] hover:bg-[#2a2a2a]"
        >
          Refresh
        </button>
      </div>
      {error && <div className="mb-2 text-[#f48771]">{error}</div>}
      {data && data.hosts.length === 0 && (
        <div className="text-[#8a8a8a]">
          No ticket trigger with an issue list. Add one with ##trigger add --source github-issues --repo owner/name
          --reply-token &lt;##secret NAME&gt; (also gitlab-issues, forgejo-issues, azure-devops).
        </div>
      )}
      {data?.hosts.map((h) => (
        <div key={h.trigger} className="mb-1 text-[#8a8a8a]">
          {h.trigger} · {h.source} {h.where}
          {h.refreshing && <span> · reading…</span>}
          {h.error && <span className="text-[#f48771]"> · {h.error}</span>}
        </div>
      ))}
      {data && data.issues.length > 0 && (
        <table className="w-full mt-2 border-collapse">
          <tbody>
            {data.issues.map((i) => {
              const host = hosts.get(i.trigger);
              const who = host?.assignee ?? '';
              const key = `${i.trigger} ${i.ref}`;
              const can = controlEnabled && !!host?.assign && !!who && !(i.assignees ?? []).includes(who);
              return (
                <tr key={key} className="border-t border-[#2a2a2a] align-top">
                  <td className="py-1 pr-2 whitespace-nowrap">
                    {i.url.startsWith('https://') ? (
                      <a href={i.url} target="_blank" rel="noopener noreferrer" className="text-[#87afff] hover:underline">
                        {i.ref}
                      </a>
                    ) : (
                      <span>{i.ref}</span>
                    )}
                  </td>
                  <td className="py-1 pr-2">{i.title}</td>
                  <td className="py-1 pr-2 text-[#8a8a8a] whitespace-nowrap">{i.where}</td>
                  <td className="py-1 pr-2">
                    {(i.labels ?? []).map((l) => (
                      <span key={l} className="mr-1 px-1 rounded bg-[#2a2a2a] text-[#8a8a8a]">
                        {l}
                      </span>
                    ))}
                  </td>
                  <td className="py-1 pr-2 text-[#8a8a8a]">{(i.assignees ?? []).join(', ')}</td>
                  <td className="py-1 whitespace-nowrap">
                    {sent[key] ? (
                      <span className="text-[#8a8a8a]">{sent[key]}</span>
                    ) : (
                      can && (
                        <button
                          type="button"
                          onClick={() => void assign(i, who)}
                          className="px-2 py-0.5 rounded border border-[#5f5f87] hover:bg-[#2a2a2a]"
                        >
                          Assign to rysh
                        </button>
                      )
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
});
