import { useState } from "react";
import {
  type FailoverServer,
  getAgentToken,
  getFailoverServers,
  setFailoverServers,
} from "../serverAddress";

// The ordered list sync falls back through (sync/failover.ts). Tokens are kept
// per entry and never rendered.

export function FailoverServers({ currentUrl }: { currentUrl: string }) {
  const [list, setList] = useState(getFailoverServers);
  const [open, setOpen] = useState(list.length > 0);

  function save(next: FailoverServer[]) {
    setFailoverServers(next);
    setList(getFailoverServers());
  }

  const listed = list.some((s) => s.url === currentUrl);

  return (
    <div className="recents">
      <button
        type="button"
        className="recents__toggle"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <span
          className={`recents__caret${open ? " recents__caret--open" : ""}`}
        >
          ▸
        </span>
        Failover ({list.length})
      </button>

      {open && (
        <>
          {list.length > 0 && (
            <ol className="recents__list failover__list">
              {list.map((server, i) => (
                <li key={server.url} className="recents__row">
                  <span className="recents__pick failover__entry">
                    <span className="recents__url">{server.url}</span>
                    {server.url === currentUrl && (
                      <span className="recents__ago">in use</span>
                    )}
                  </span>
                  {i > 0 && (
                    <button
                      type="button"
                      className="recents__forget"
                      aria-label={`Prefer ${server.url}`}
                      title="Move up"
                      onClick={() => {
                        save([
                          ...list.slice(0, i - 1),
                          server,
                          ...list.slice(i - 1, i),
                          ...list.slice(i + 1),
                        ]);
                      }}
                    >
                      ↑
                    </button>
                  )}
                  <button
                    type="button"
                    className="recents__forget"
                    aria-label={`Remove ${server.url} from failover`}
                    title="Remove from failover"
                    onClick={() => save(list.filter((_, j) => j !== i))}
                  >
                    ×
                  </button>
                </li>
              ))}
            </ol>
          )}
          {!listed && (
            <button
              type="button"
              className="btn failover__add"
              onClick={() =>
                save([
                  ...list,
                  { url: currentUrl, token: getAgentToken() ?? "" },
                ])
              }
            >
              Add this server
            </button>
          )}
          <p className="server-status__hint">
            {list.length < 2
              ? "Add at least two servers. Connect to each one, then add it here."
              : "When the server in use stops answering for about 30 s, sync moves to the next one that does, and back up the list when a higher one returns."}
          </p>
        </>
      )}
    </div>
  );
}
