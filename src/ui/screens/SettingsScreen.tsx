import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AI_TASKS,
  AI_TASK_LABELS,
  API_KEY_MASK,
  type AiTask,
  type ApiError,
  type LlmTestResponse,
  type MemberSettingsView,
  type ProviderView,
  type SettingsView,
} from "../../shared/api";
import {
  ApiRequestError,
  getSettings,
  getUsage,
  isMemberSettings,
  listLlmModels,
  putSettings,
  testLlm,
} from "../api";
import { useAuth } from "../auth";
import { decodeTaskModel, encodeTaskModel } from "../../shared/taskModels";
import { modelMark } from "../modelMarks";
import { ProvidersSection } from "./ProvidersSection";
import { TaskModelPicker } from "./TaskModelPicker";
import { TeamSection } from "./TeamSection";
import { ErrorNotice, Shell } from "./Shell";

const PRESETS = [
  { id: "ollama", label: "Ollama", url: "http://127.0.0.1:11434/v1" },
  { id: "lmstudio", label: "LM Studio", url: "http://127.0.0.1:1234/v1" },
  { id: "custom", label: "Custom", url: "" },
] as const;
type PresetId = (typeof PRESETS)[number]["id"];

const asApiError = (error: unknown): ApiError =>
  error instanceof ApiRequestError ? error.error : { code: "INTERNAL", message: (error as Error).message };

const HINTS: Partial<Record<ApiError["code"], string>> = {
  LLM_UNREACHABLE: "Check that the server is running and the URL and port are right.",
  LLM_UNAUTHORIZED: "Check the API key. Local servers usually need none.",
  LLM_MODEL_NOT_FOUND: "Pick a model from the list, or install it first.",
  LLM_TIMEOUT: "The model may still be loading. Try again, or raise the timeout.",
};

/** The host a URL sends deck content to, when it isn't this machine. */
function remoteHost(url: string): string | null {
  try {
    const host = new URL(url).hostname.replace(/^\[|\]$/g, "");
    return host === "localhost" || host === "::1" || /^127\./.test(host) ? null : host;
  } catch {
    return null;
  }
}

function presetFor(url: string): PresetId {
  const normalized = url.trim().replace(/\/+$/, "");
  return PRESETS.find((preset) => preset.url && preset.url === normalized)?.id ?? "custom";
}

const NO_TASK_MODELS: Record<AiTask, string> = { rewrite: "", generate: "", draft: "", chat: "" };

/** Settings → Local model: where the LLM is, which model, and a connection test. */
export function SettingsScreen() {
  const auth = useAuth();
  const isTeamAdmin = auth?.session?.mode === "team" && auth.session.user?.role === "admin";
  const isTeamMember = auth?.session?.mode === "team" && auth.session.user?.role === "member";
  const isTeamViewer = auth?.session?.mode === "team" && auth.session.user?.role === "viewer";
  const [tab, setTab] = useState<"ai" | "team">(() =>
    isTeamAdmin && typeof window !== "undefined" && window.location.hash === "#team" ? "team" : "ai",
  );
  const queryClient = useQueryClient();
  const settings = useQuery({ queryKey: ["settings"], queryFn: getSettings, enabled: !isTeamViewer });
  // US-25: session token totals, fresh each time Settings opens.
  const usage = useQuery({
    queryKey: ["usage"],
    queryFn: getUsage,
    staleTime: 0,
    refetchOnMount: "always",
    enabled: !isTeamMember && !isTeamViewer,
  });
  const [baseUrl, setBaseUrl] = useState("");
  const [preset, setPreset] = useState<PresetId>("ollama");
  const [model, setModel] = useState("");
  // US-19: a model per AI task; "" means the default model. US-24: values are encoded task models
  // (a local ID as is, a provider's model as JSON).
  const [taskModels, setTaskModels] = useState<Record<AiTask, string>>(NO_TASK_MODELS);
  // US-24: each provider's chat models, for the task pickers; null while unknown.
  const [providerModels, setProviderModels] = useState<Record<string, string[] | null>>({});
  const [apiKey, setApiKey] = useState("");
  const [keyTouched, setKeyTouched] = useState(false);
  const [temperature, setTemperature] = useState(0.2);
  const [timeoutS, setTimeoutS] = useState(60);
  const [repairRounds, setRepairRounds] = useState(1);
  const [models, setModels] = useState<string[] | null>(null);
  const [modelsError, setModelsError] = useState<ApiError | null>(null);
  const [loadingModels, setLoadingModels] = useState(false);
  const [test, setTest] = useState<{ result?: LlmTestResponse; error?: ApiError; running?: boolean }>({});
  const [saveError, setSaveError] = useState<ApiError | null>(null);
  const [saved, setSaved] = useState(false);
  const [activeNav, setActiveNav] = useState<"provider" | "routing" | "bounds" | "diagnostics" | "providers">(
    "provider",
  );

  // US-24: list each provider's chat models for the task pickers (again when providers change).
  const adminProviders =
    settings.data && !isMemberSettings(settings.data) ? settings.data.providers : undefined;
  const providerIds = (adminProviders ?? []).map((provider) => provider.id).join(",");
  useEffect(() => {
    if (!providerIds) return;
    let current = true;
    for (const id of providerIds.split(","))
      listLlmModels({ providerId: id })
        .then((response) => response.models.map((item) => item.id))
        .catch(() => null)
        .then((ids) => {
          if (current) setProviderModels((old) => ({ ...old, [id]: ids }));
        });
    return () => {
      current = false;
    };
  }, [providerIds]);

  // The key to send for an unsaved connection: left out keeps the saved one.
  const keyForRequest = () => (keyTouched ? apiKey || null : undefined);

  /** Lists the server's models; `keep` leaves the chosen default alone (used on load). */
  const refreshModels = async (url = baseUrl, keep = false) => {
    if (!url) return;
    setLoadingModels(true);
    setModelsError(null);
    try {
      const response = await listLlmModels({ baseUrl: url, apiKey: keyForRequest() });
      setModels(response.models.map((item) => item.id));
      if (!keep && response.models.length && !response.models.some((item) => item.id === model))
        setModel(response.models[0]!.id);
    } catch (error) {
      setModels(null);
      setModelsError(asApiError(error));
    } finally {
      setLoadingModels(false);
    }
  };

  useEffect(() => {
    if (!settings.data || isMemberSettings(settings.data)) return;
    const llm = settings.data.llm;
    const url = llm?.baseUrl ?? PRESETS[0].url;
    setBaseUrl(url);
    setPreset(presetFor(url));
    setModel(llm?.model ?? "");
    const saved = (llm ? llm.taskModels : settings.data.paidTaskModels) ?? {};
    setTaskModels(
      Object.fromEntries(AI_TASKS.map((task) => [task, encodeTaskModel(saved[task])])) as Record<
        AiTask,
        string
      >,
    );
    setApiKey(llm?.apiKey ? API_KEY_MASK : "");
    setKeyTouched(false);
    if (llm) {
      setTemperature(llm.temperature);
      setTimeoutS(Math.round(llm.timeoutMs / 1000));
      setRepairRounds(llm.maxRepairRounds);
      // US-19: list the models now, so a task model the server lost is marked at once.
      void refreshModels(url, true);
    }
    // Runs when saved LLM settings arrive (a provider change keeps the same llm object, so unsaved
    // edits here survive it); refreshModels only reads values set just above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.data && !isMemberSettings(settings.data) ? settings.data.llm : undefined]);

  const pickPreset = (id: PresetId) => {
    setPreset(id);
    const url = PRESETS.find((item) => item.id === id)!.url;
    if (url) {
      setBaseUrl(url);
      void refreshModels(url);
    }
  };

  const runTest = async () => {
    setTest({ running: true });
    try {
      setTest({
        result: await testLlm({ baseUrl, model, apiKey: keyForRequest(), timeoutMs: timeoutS * 1000 }),
      });
    } catch (error) {
      setTest({ error: asApiError(error) });
    }
  };

  const save = async () => {
    setSaveError(null);
    setSaved(false);
    try {
      const next = await putSettings({
        llm: {
          baseUrl,
          model: model || null,
          ...(keyTouched ? { apiKey: apiKey || null } : {}),
          temperature,
          timeoutMs: timeoutS * 1000,
          maxRepairRounds: repairRounds,
          taskModels: Object.fromEntries(AI_TASKS.map((task) => [task, decodeTaskModel(taskModels[task])])),
        },
      });
      queryClient.setQueryData(["settings"], next);
      setSaved(true);
    } catch (error) {
      setSaveError(asApiError(error));
    }
  };

  // US-21: provider changes update the cached settings without touching the local LLM fields.
  const setProviders = (providers: ProviderView[]) =>
    queryClient.setQueryData<SettingsView>(["settings"], (old) =>
      old ? { ...old, providers: providers.length ? providers : undefined } : old,
    );

  const disconnect = async () => {
    try {
      queryClient.setQueryData(["settings"], await putSettings({ llm: null }));
      setModels(null);
      setTest({});
    } catch (error) {
      setSaveError(asApiError(error));
    }
  };

  if (isTeamViewer) {
    return (
      <Shell crumb="Settings">
        <section className="settings" data-testid="viewer-settings-notice">
          <header className="settings-head">
            <div>
              <h1>Settings</h1>
              <p className="muted">
                Viewers have read-only access and cannot view or change workspace settings.
              </p>
            </div>
          </header>
        </section>
      </Shell>
    );
  }
  if (settings.isPending) return <Shell crumb="Settings">Loading settings…</Shell>;
  if (settings.isError)
    return (
      <Shell crumb="Settings">
        <ErrorNotice error={asApiError(settings.error)} />
      </Shell>
    );
  if (isMemberSettings(settings.data)) {
    return (
      <Shell crumb="Settings">
        <MemberAiStatusView view={settings.data} />
      </Shell>
    );
  }
  const adminSettings: SettingsView = settings.data;

  const host = remoteHost(baseUrl);
  const reason = !/^https?:\/\/\S+$/i.test(baseUrl.trim())
    ? "Enter an http:// or https:// base URL."
    : !model
      ? "Pick a model."
      : null;
  const offered =
    models && model && !models.includes(model) ? [model, ...models] : (models ?? (model ? [model] : []));
  // US-21 (D40): lists hold chat models only, so a saved model can be "not a chat model".
  const defaultMark = modelMark(model, models);

  return (
    <Shell
      crumb="Settings"
      actions={
        tab === "ai" ? (
          <>
            {reason ? (
              <span className="muted" data-testid="save-reason">
                {reason}
              </span>
            ) : null}
            <button type="button" className="primary" disabled={Boolean(reason)} onClick={() => void save()}>
              Save
            </button>
          </>
        ) : undefined
      }
    >
      {isTeamAdmin ? (
        <div className="settings-tabs" role="tablist" aria-label="Settings sections">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "ai"}
            className={tab === "ai" ? "settings-tab active" : "settings-tab"}
            onClick={() => setTab("ai")}
          >
            AI &amp; engine
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "team"}
            className={tab === "team" ? "settings-tab active" : "settings-tab"}
            onClick={() => setTab("team")}
          >
            Team
          </button>
        </div>
      ) : null}
      {isTeamAdmin && tab === "team" ? (
        <TeamSection />
      ) : (
        <div className="settings-layout">
          <nav className="settings-nav" aria-label="Preferences">
            <p className="eyebrow">Preferences</p>
            {(
              [
                ["provider", "Local AI & engine"],
                ["routing", "Task routing"],
                ["bounds", "Sampling & repair"],
                ["diagnostics", "Diagnostics"],
                ["providers", "Providers"],
              ] as const
            ).map(([sectionId, label]) => (
              <a
                key={sectionId}
                href={`#${sectionId}`}
                className={activeNav === sectionId ? "active" : undefined}
                onClick={() => setActiveNav(sectionId)}
              >
                {label}
                {sectionId === "provider" ? <i className="dot" aria-hidden="true" /> : null}
              </a>
            ))}
            <div className="engine-card small">
              <span>
                <i className={adminSettings.llm ? "dot" : "dot danger"} aria-hidden="true" />{" "}
                {adminSettings.llm ? "Engine ready" : "Not configured"}
              </span>
              {adminSettings.llm ? <span className="muted mono">{model || "no model"}</span> : null}
            </div>
          </nav>
          <section className="settings" aria-labelledby="llm-title">
            <header className="canva-page-head settings-head">
              <div>
                <h1 id="llm-title">
                  Local AI &amp; inference engine{" "}
                  {host ? (
                    <span className="tag danger">Remote</span>
                  ) : (
                    <span className="tag ok">Local only</span>
                  )}
                </h1>
                <p className="muted">
                  {host
                    ? "Connected to a remote OpenAI-compatible endpoint. Settings are stored outside your decks."
                    : "Private by default — loopback URLs keep rewriting, generation, and chat on this machine."}
                </p>
              </div>
            </header>
            {saveError ? <ErrorNotice error={saveError} /> : null}
            {saved ? (
              <p className="ok" role="status">
                Saved. AI features use {model}.
              </p>
            ) : null}
            <div className="settings-card" id="provider">
              <h2 className="card-title">Inference provider</h2>
              <fieldset className="choices segmented-radios">
                <legend>Server</legend>
                {PRESETS.map((item) => (
                  <label key={item.id} className="choice">
                    <input
                      type="radio"
                      name="preset"
                      checked={preset === item.id}
                      onChange={() => pickPreset(item.id)}
                    />
                    {item.label}
                  </label>
                ))}
              </fieldset>
              <label className="field">
                <span>Base URL</span>
                <input
                  value={baseUrl}
                  onChange={(event) => {
                    setBaseUrl(event.target.value);
                    setPreset(presetFor(event.target.value));
                  }}
                  onBlur={() => void refreshModels()}
                  placeholder="http://127.0.0.1:11434/v1"
                />
              </label>
              {host ? (
                <p className="warning" data-testid="remote-notice">
                  Deck content will be sent to {host}.
                </p>
              ) : null}
              <div className="kit-row">
                <label className="field compact">
                  <span>Model</span>
                  <select aria-label="Model" value={model} onChange={(event) => setModel(event.target.value)}>
                    {offered.length ? null : <option value="">No model</option>}
                    {offered.map((id) => (
                      <option key={id} value={id}>
                        {id === model && defaultMark === "not a chat model" ? `${id} (not a chat model)` : id}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  type="button"
                  onClick={() => void refreshModels()}
                  disabled={loadingModels || !baseUrl}
                >
                  {loadingModels ? "Loading…" : "Refresh models"}
                </button>
              </div>
              {defaultMark === "not a chat model" ? (
                <p className="field-error" data-testid="model-not-chat">
                  {model} is not a chat model. Pick another model.
                </p>
              ) : null}
              {models && models.length === 0 ? (
                <p className="warning" data-testid="no-models">
                  No models — <code>ollama pull &lt;model&gt;</code>
                </p>
              ) : null}
              {modelsError ? (
                <div data-testid="models-error">
                  <ErrorNotice error={modelsError} />
                  {HINTS[modelsError.code] ? <p className="muted">{HINTS[modelsError.code]}</p> : null}
                </div>
              ) : null}
              <label className="field narrow">
                <span>API key (optional)</span>
                <input
                  type="password"
                  autoComplete="off"
                  value={apiKey}
                  onChange={(event) => {
                    setApiKey(event.target.value);
                    setKeyTouched(true);
                  }}
                  onFocus={() => {
                    if (apiKey === API_KEY_MASK) {
                      setApiKey("");
                      setKeyTouched(true);
                    }
                  }}
                />
              </label>
            </div>
            <div className="settings-card" id="routing">
              <h2 className="card-title">Task routing</h2>
              <fieldset className="task-models" data-testid="task-models">
                <legend>Model for each task</legend>
                <p className="muted">
                  Pick a specific model per task, or leave &ldquo;Same as default&rdquo; to use the local
                  model above.
                </p>
                {AI_TASKS.map((task) => (
                  <TaskModelPicker
                    key={task}
                    task={task}
                    value={taskModels[task]}
                    defaultModel={model}
                    localModels={models}
                    providers={adminSettings.providers ?? []}
                    providerModels={providerModels}
                    onChange={(value) => setTaskModels({ ...taskModels, [task]: value })}
                  />
                ))}
              </fieldset>
            </div>
            <div className="settings-card" id="bounds">
              <h2 className="card-title">Sampling &amp; repair bounds</h2>
              <div className="bounds">
                <RangeField
                  label="Temperature"
                  min={0}
                  max={2}
                  step={0.1}
                  value={temperature}
                  onChange={setTemperature}
                  hint={["0 (strict)", "2 (creative)"]}
                />
                <RangeField
                  label="Timeout (seconds)"
                  min={5}
                  max={600}
                  step={5}
                  value={timeoutS}
                  onChange={setTimeoutS}
                  hint={["5 s", "600 s"]}
                />
                <RangeField
                  label="Repair rounds"
                  min={0}
                  max={3}
                  step={1}
                  value={repairRounds}
                  onChange={setRepairRounds}
                  hint={["0 (fail fast)", "3 (keep fixing)"]}
                />
              </div>
            </div>
            <div className="settings-card" id="diagnostics">
              <h2 className="card-title">Diagnostics</h2>
              <div className="kit-row">
                <button
                  type="button"
                  onClick={() => void runTest()}
                  disabled={Boolean(reason) || test.running}
                >
                  {test.running ? "Testing…" : "Test"}
                </button>
                {adminSettings.llm ? (
                  <button type="button" className="danger" onClick={() => void disconnect()}>
                    Disconnect
                  </button>
                ) : null}
              </div>
              <div data-testid="test-result" aria-live="polite">
                {test.result ? (
                  <p className="ok">
                    “{test.result.reply}” in {test.result.latencyMs} ms
                  </p>
                ) : null}
                {test.error ? (
                  <>
                    <ErrorNotice error={test.error} />
                    {HINTS[test.error.code] ? <p className="muted">{HINTS[test.error.code]}</p> : null}
                  </>
                ) : null}
              </div>
            </div>
            <ProvidersSection
              providers={adminSettings.providers ?? []}
              onChange={setProviders}
              usage={usage.data}
            />
          </section>
        </div>
      )}
    </Shell>
  );
}

/** Read-only AI task availability for Team Members (no provider URLs, key hints, or Team controls). */
function MemberAiStatusView({ view }: { view: MemberSettingsView }) {
  return (
    <section className="settings" aria-labelledby="member-ai-title" data-testid="member-ai-status">
      <header className="settings-head">
        <div>
          <h1 id="member-ai-title">
            AI task availability{" "}
            <span className={view.aiAvailable ? "tag ok" : "tag"}>
              {view.aiAvailable ? "Available" : "Not configured"}
            </span>
          </h1>
          <p className="muted">AI providers, API keys, and team accounts are managed by a Team Admin.</p>
        </div>
      </header>
      <div className="settings-card">
        <h2 className="card-title">Tasks</h2>
        <ul className="team-list">
          {AI_TASKS.map((task) => {
            const entry = view.tasks[task];
            return (
              <li key={task} className="team-row" data-testid={`member-task-${task}`}>
                <div className="team-user-info">
                  <div className="team-user-head">
                    <strong>{AI_TASK_LABELS[task]}</strong>
                    <span className={entry.configured ? "tag ok" : "tag"}>
                      {entry.configured ? "Configured" : "Not configured"}
                    </span>
                    {entry.configured && entry.paid ? <span className="tag accent">Hosted</span> : null}
                  </div>
                  <span className="muted small mono">
                    {entry.configured
                      ? `${entry.label}${entry.model ? ` · ${entry.model}` : ""}`
                      : "Ask an Admin to configure"}
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}

/** A slider with a number box for exact values; both edit the same setting. */
function RangeField({
  label,
  min,
  max,
  step,
  value,
  onChange,
  hint,
}: {
  label: string;
  min: number;
  max: number;
  step: number;
  value: number;
  onChange: (value: number) => void;
  hint: [string, string];
}) {
  return (
    <div className="range-field">
      <label className="range-head">
        <span>{label}</span>
        <input
          type="number"
          min={min}
          max={max}
          step={step}
          value={value}
          onChange={(event) => onChange(Number(event.target.value))}
        />
      </label>
      <input
        type="range"
        aria-label={`${label} slider`}
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
      />
      <span className="range-hint mono">
        <span>{hint[0]}</span>
        <span>{hint[1]}</span>
      </span>
    </div>
  );
}
