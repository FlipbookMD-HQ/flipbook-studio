export type StudioToolId = "write" | "layout" | "media" | "ai" | "history" | "violations";

export interface StudioTool {
  id: StudioToolId;
  label: string;
}

export const STUDIO_TOOLS: StudioTool[] = [
  { id: "write", label: "Write" },
  { id: "layout", label: "Layout & Theme" },
  { id: "media", label: "Media" },
  { id: "ai", label: "AI & Chat" },
  { id: "history", label: "History" },
  { id: "violations", label: "Violations" },
];

function ToolIcon({ id }: { id: StudioToolId }) {
  switch (id) {
    case "write":
      return (
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.9">
          <path d="M4 20h4l10.5-10.5a2 2 0 0 0-4-4L4 16v4z" />
          <path d="M13.5 6.5l4 4" />
        </svg>
      );
    case "layout":
      return (
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.9">
          <rect x="3.5" y="3.5" width="17" height="17" rx="2.5" />
          <path d="M3.5 9.5h17M10 9.5v11" />
        </svg>
      );
    case "media":
      return (
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.9">
          <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" />
          <circle cx="9" cy="9.5" r="1.5" fill="currentColor" stroke="none" />
          <path d="M4.5 17l4.5-4.5 3.5 3.5 3-3 4 4" />
        </svg>
      );
    case "ai":
      return (
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.9">
          <path d="M12 3l2.2 5.3L19.5 10.5l-5.3 2.2L12 18l-2.2-5.3L4.5 10.5l5.3-2.2L12 3z" />
        </svg>
      );
    case "history":
      return (
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.9">
          <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
          <path d="M3 3v5h5" />
          <path d="M12 7v5l3 2" />
        </svg>
      );
    case "violations":
      return (
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.9">
          <path d="M12 3.5L2.5 20h19L12 3.5z" />
          <path d="M12 10v4.5M12 17.5h.01" strokeLinecap="round" />
        </svg>
      );
  }
}

/** Notion-style double-chevron collapse icon. */
function CollapseChevronsIcon() {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.7">
      <path d="M9.5 3.5L5 8l4.5 4.5M13 3.5L8.5 8 13 12.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Canva-style left icon rail for DeckStudioScreen contextual drawers. */
export function ToolRail({
  active,
  violationCount,
  readOnly,
  collapsed = false,
  onToggleCollapse,
  onSelect,
}: {
  active: StudioToolId | null;
  violationCount: number;
  readOnly?: boolean;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
  onSelect: (id: StudioToolId) => void;
}) {
  const tools = readOnly ? STUDIO_TOOLS.filter((t) => t.id === "violations") : STUDIO_TOOLS;
  if (tools.length === 0) return null;
  return (
    <aside
      className={collapsed ? "tool-rail collapsed" : "tool-rail"}
      aria-label="Deck tools"
      aria-hidden={collapsed || undefined}
      data-testid="tool-rail"
    >
      {onToggleCollapse ? (
        <button
          type="button"
          className="notion-collapse-btn tool-rail-collapse"
          aria-label="Collapse tools sidebar"
          aria-expanded={!collapsed}
          title="Collapse tools"
          data-testid="collapse-tool-rail"
          onClick={onToggleCollapse}
        >
          <CollapseChevronsIcon />
        </button>
      ) : null}
      {tools.map((tool) => {
        const pressed = active === tool.id;
        return (
          <button
            key={tool.id}
            type="button"
            className={pressed ? "tool-rail-btn active" : "tool-rail-btn"}
            aria-pressed={pressed}
            aria-label={tool.label}
            title={tool.label}
            data-testid={`tool-${tool.id}`}
            onClick={() => onSelect(tool.id)}
          >
            <span className="tool-rail-icon" aria-hidden="true">
              <ToolIcon id={tool.id} />
            </span>
            <span className="tool-rail-label">{tool.label}</span>
            {tool.id === "violations" && violationCount > 0 ? (
              <span className="tool-rail-badge" data-testid="tool-violations-badge">
                {violationCount}
              </span>
            ) : null}
          </button>
        );
      })}
    </aside>
  );
}
