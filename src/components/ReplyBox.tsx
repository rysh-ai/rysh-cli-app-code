import { useState, type ClipboardEvent, type KeyboardEvent } from 'react';
import { findPane, useStore } from '../store';
import { sendCommand } from '../utils/commands';

// Sprint 0.2.19 W5 (W-G1, desktop half): a one-line reply to a pane whose
// agent needs the user, without focusing the terminal first. The reply is
// sent exactly as typed keys would be: the text plus a carriage return as ONE
// raw input, so an agent prompt receives a whole line at once. A remote
// interactive pane takes the same bytes through the upstream forward, as in
// PaneBox's key handler.

interface Props {
  paneId: string;
  /** Shown as "Reply to <paneName>"; the pane's title when omitted. */
  paneName?: string;
  autoFocus?: boolean;
  onSent?: (text: string) => void;
  onClose?: () => void;
}

/** UTF-8 bytes of s, base64 (btoa alone takes Latin-1 only). */
function utf8Base64(s: string): string {
  let bin = '';
  for (const b of new TextEncoder().encode(s)) bin += String.fromCharCode(b);
  return btoa(bin);
}

export function ReplyBox({ paneId, paneName, autoFocus, onSent, onClose }: Props) {
  const [text, setText] = useState('');
  const connected = useStore((s) => !!s.ws && s.ws.readyState === WebSocket.OPEN);
  const pane = useStore((s) => findPane(s.snapshot, paneId));

  const reason = !connected ? 'not connected' : !pane ? 'pane is closed' : '';
  const disabled = reason !== '';
  const name = paneName || pane?.title || paneId;

  const send = () => {
    // One reply is one line: pasted line breaks become spaces.
    const line = text.replace(/\r\n|\r|\n/g, ' ');
    if (disabled || !pane || line.trim() === '') return;
    const b64 = utf8Base64(line + '\r');
    if (pane.remote_interactive && pane.controlling_share_id) {
      sendCommand('remote_forward_command', { command_type: 'raw_keystroke', payload: b64 });
    } else {
      sendCommand('raw_key_input', { pane_id: pane.id, data: b64 });
    }
    setText('');
    onSent?.(line);
  };

  // An <input> drops pasted line breaks, which would glue the lines' words
  // together; paste them as spaces at the cursor instead.
  const onPaste = (e: ClipboardEvent<HTMLInputElement>) => {
    const pasted = e.clipboardData.getData('text');
    if (!/[\r\n]/.test(pasted)) return;
    e.preventDefault();
    const el = e.currentTarget;
    const start = el.selectionStart ?? text.length;
    const end = el.selectionEnd ?? text.length;
    setText(text.slice(0, start) + pasted.replace(/\r\n|\r|\n/g, ' ') + text.slice(end));
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose?.();
      return;
    }
    if (e.key !== 'Enter' || e.shiftKey) return;
    // An IME composing a word uses Enter to commit it, not to send.
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    e.preventDefault();
    send();
  };

  return (
    <div className="flex flex-col gap-1 border border-[#444] bg-[#1c1c1c] p-2 text-sm text-[#d0d0d0]">
      <div className="flex items-center justify-between">
        <span className="truncate">Reply to {name}</span>
        <button type="button" aria-label="Close" onClick={() => onClose?.()} className="px-1 text-[#888] hover:text-white">
          ×
        </button>
      </div>
      <div className="flex gap-1">
        <input
          type="text"
          aria-label="Reply"
          value={text}
          disabled={disabled}
          autoFocus={autoFocus}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
          placeholder={disabled ? '' : 'Type a reply, Enter to send'}
          className="min-w-0 flex-1 bg-[#111] px-2 py-1 outline-none disabled:opacity-50"
        />
        <button
          type="button"
          onClick={send}
          disabled={disabled || text.trim() === ''}
          className="bg-[#2d4f7c] px-3 py-1 text-white disabled:opacity-40"
        >
          Send
        </button>
      </div>
      {reason && <span className="text-xs text-[#d7875f]">{reason}</span>}
    </div>
  );
}
