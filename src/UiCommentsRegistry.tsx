import { useCallback, useEffect, useMemo, useState } from "react";
import type { UiComment, UiCommentStatus } from "./types";
import { STATUS_ORDER, useUiCommentsConfig } from "./config";
import { useCommentsList } from "./useCommentsList";
import { notifyUiCommentsChanged, openUiCommentsWindow } from "./events";

/** Фильтры реестра. `Все`/пустая строка означают «не ограничивать». */
type RegistryFilters = {
  status: string;
  screen: string;
  channel: string;
  date: string;
  q: string;
  shotsOnly: boolean;
};

const EMPTY_FILTERS: RegistryFilters = {
  status: "Все",
  screen: "Все",
  channel: "Все",
  date: "",
  q: "",
  shotsOnly: false,
};

/** Query из hash (`#/comments?…`), а если его нет — обычный search. */
function registryQuery(): URLSearchParams {
  const hash = window.location.hash || "";
  const at = hash.indexOf("?");
  if (at >= 0) return new URLSearchParams(hash.slice(at + 1));
  return new URLSearchParams(window.location.search);
}

function truthy(value: string | null): boolean {
  return value === "1" || value === "true" || value === "yes";
}

/**
 * Ссылка с того же экрана несёт `channel` и `date` рабочего пространства:
 * из планировщика и проверок оператор попадает в реестр уже с фильтром.
 * `unclear` и прочие чужие параметры игнорируем.
 */
function filtersFromQuery(params: URLSearchParams): RegistryFilters {
  const status = params.get("status") || "";
  return {
    status: (STATUS_ORDER as string[]).includes(status) ? status : "Все",
    screen: params.get("screen") || params.get("route") || "Все",
    channel: params.get("channel") || "Все",
    date: params.get("date") || "",
    q: params.get("q") || "",
    shotsOnly: truthy(params.get("shot")) || truthy(params.get("shots")),
  };
}

function hasFilters(filters: RegistryFilters): boolean {
  return (
    filters.status !== "Все" ||
    filters.screen !== "Все" ||
    filters.channel !== "Все" ||
    !!filters.date ||
    !!filters.q.trim() ||
    filters.shotsOnly
  );
}

/**
 * Реестр замечаний: сводка, фильтры, снимки и ответы.
 * Компонент самостоятельный — все стили в `styles.css` модуля.
 */
export function UiCommentsRegistry() {
  const { api, labels, user } = useUiCommentsConfig();
  const library = useCommentsList(api, {}, "ui-comments:registry");
  const [filters, setFilters] = useState<RegistryFilters>(() => filtersFromQuery(registryQuery()));
  const { status, screen, channel, date, q, shotsOnly } = filters;
  const [targetId, setTargetId] = useState(() => (registryQuery().get("comment") || "").trim());

  const update = useCallback((patch: Partial<RegistryFilters>) => {
    setFilters((prev) => ({ ...prev, ...patch }));
  }, []);

  // Ссылка вида #/comments?comment=<id> открывает карточку и подсвечивает её.
  // Слушаем hashchange: переход по ссылке с того же экрана не перемонтирует
  // компонент, поэтому одного эффекта на монтирование мало.
  useEffect(() => {
    const read = () => {
      const params = registryQuery();
      setTargetId((params.get("comment") || "").trim());
      setFilters(filtersFromQuery(params));
    };
    window.addEventListener("hashchange", read);
    window.addEventListener("popstate", read);
    return () => {
      window.removeEventListener("hashchange", read);
      window.removeEventListener("popstate", read);
    };
  }, []);

  // Фильтры живут в адресе: ссылкой на «новые замечания по каналу» можно
  // поделиться, а переход из другого экрана сразу их применяет.
  useEffect(() => {
    const params = new URLSearchParams();
    if (status !== "Все") params.set("status", status);
    if (screen !== "Все") params.set("screen", screen);
    if (channel !== "Все") params.set("channel", channel);
    if (date) params.set("date", date);
    if (q.trim()) params.set("q", q.trim());
    if (shotsOnly) params.set("shot", "1");
    if (targetId) params.set("comment", targetId);
    const query = params.toString();
    const path = (window.location.hash || "#/comments").split("?")[0] || "#/comments";
    const next = `${path}${query ? `?${query}` : ""}`;
    if (window.location.hash !== next) {
      window.history.replaceState(null, "", next);
    }
  }, [status, screen, channel, date, q, shotsOnly, targetId]);

  useEffect(() => {
    if (!targetId || library.loading) return;
    const node = document.querySelector(`[data-comment-id="${CSS.escape(targetId)}"]`);
    node?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [targetId, library.loading, library.data.length]);

  const screens = useMemo(() => {
    const seen = new Map<string, string>();
    for (const item of library.data) {
      if (!item.route || seen.has(item.route)) continue;
      seen.set(item.route, item.routeTitle || item.route);
    }
    return [...seen.entries()].sort((a, b) => a[1].localeCompare(b[1], "ru"));
  }, [library.data]);

  const channels = useMemo(() => {
    const seen = new Map<string, string>();
    for (const item of library.data) {
      const value = item.channelId || item.channelName;
      if (!value || seen.has(value)) continue;
      seen.set(value, item.channelName || value);
    }
    return [...seen.entries()].sort((a, b) => a[1].localeCompare(b[1], "ru"));
  }, [library.data]);

  const dates = useMemo(() => {
    const seen = new Set<string>();
    for (const item of library.data) {
      if (item.date) seen.add(item.date);
    }
    return [...seen].sort((a, b) => b.localeCompare(a));
  }, [library.data]);

  // Область: канал, день, экран и поиск. Счётчики считаем по ней, чтобы
  // цифры на карточках совпадали с тем, что видно после клика.
  const scope = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return library.data.filter((item) => {
      if (screen !== "Все" && item.route !== screen) return false;
      if (channel !== "Все" && item.channelId !== channel && item.channelName !== channel) return false;
      if (date && item.date !== date) return false;
      if (needle) {
        const haystack =
          `${item.text} ${item.author} ${item.authorUsername} ${item.routeTitle} ${item.channelName} ${item.channelId} ${item.resolution}`.toLowerCase();
        if (!haystack.includes(needle)) return false;
      }
      return true;
    });
  }, [library.data, screen, channel, date, q]);

  const summary = useMemo(() => {
    const count = (value: UiCommentStatus) => scope.filter((item) => item.status === value).length;
    return {
      total: scope.length,
      new: count("new"),
      inWork: count("in_work"),
      fixed: count("fixed"),
      rejected: count("rejected"),
      shots: scope.filter((item) => item.hasScreenshot).length,
    };
  }, [scope]);

  const rows = useMemo(
    () =>
      scope.filter((item) => {
        if (status !== "Все" && item.status !== status) return false;
        if (shotsOnly && !item.hasScreenshot) return false;
        return true;
      }),
    [scope, status, shotsOnly]
  );

  // Счётчики работают как фильтры, как в «Проверках» и «Операциях»:
  // клик по статусу ставит его, повторный — снимает, «Со снимком» и статус
  // взаимоисключающие.
  const pickStatus = (value: string) => update({ status: value, shotsOnly: false });
  const toggleShots = () => update({ shotsOnly: !shotsOnly, status: "Все" });
  const resetFilters = () => setFilters({ ...EMPTY_FILTERS });

  // Что именно не нашлось: перечисляем фильтры, а не показываем сухое «пусто».
  const filterSummary = useMemo(() => {
    const parts: string[] = [];
    if (status !== "Все") parts.push(`статус «${labels.statuses[status as UiCommentStatus] || status}»`);
    if (shotsOnly) parts.push("только со снимком");
    if (screen !== "Все") parts.push(`экран «${screens.find(([route]) => route === screen)?.[1] || screen}»`);
    if (channel !== "Все") parts.push(`канал «${channels.find(([value]) => value === channel)?.[1] || channel}»`);
    if (date) parts.push(`день ${formatDate(date)}`);
    if (q.trim()) parts.push(`поиск «${q.trim()}»`);
    return parts.join(", ");
  }, [status, shotsOnly, screen, channel, date, q, screens, channels, labels.statuses]);

  return (
    <section className="uic-page">
      <header className="uic-page-head">
        <div>
          <div className="uic-breadcrumbs">Комментарии по интерфейсу</div>
          <h1 className="uic-page-title">
            {labels.registryTitle} <span className="uic-muted">· {labels.registrySubtitle}</span>
          </h1>
        </div>
        <div className="uic-page-actions">
          <button className="uic-btn" onClick={library.reload} disabled={library.loading}>
            {library.loading ? "Обновляем…" : "Обновить"}
          </button>
          <button className="uic-btn uic-btn-primary" onClick={openUiCommentsWindow}>
            Оставить замечание
          </button>
        </div>
      </header>

      <div className="uic-summary">
        <SummaryCard
          label="Всего"
          value={summary.total}
          active={status === "Все" && !shotsOnly}
          onClick={() => pickStatus("Все")}
        />
        <SummaryCard
          label={labels.statuses.new}
          value={summary.new}
          tone="warn"
          active={status === "new"}
          onClick={() => pickStatus(status === "new" ? "Все" : "new")}
        />
        <SummaryCard
          label={labels.statuses.in_work}
          value={summary.inWork}
          tone="accent"
          active={status === "in_work"}
          onClick={() => pickStatus(status === "in_work" ? "Все" : "in_work")}
        />
        <SummaryCard
          label={labels.statuses.fixed}
          value={summary.fixed}
          tone="ok"
          active={status === "fixed"}
          onClick={() => pickStatus(status === "fixed" ? "Все" : "fixed")}
        />
        <SummaryCard
          label={labels.statuses.rejected}
          value={summary.rejected}
          tone="muted"
          active={status === "rejected"}
          onClick={() => pickStatus(status === "rejected" ? "Все" : "rejected")}
        />
        <SummaryCard
          label="Со снимком"
          value={summary.shots}
          active={shotsOnly}
          onClick={toggleShots}
        />
      </div>

      <div className="uic-toolbar">
        <div className="uic-search">
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <circle cx="7" cy="7" r="4.5" />
            <path d="m10.5 10.5 3 3" />
          </svg>
          <input
            value={q}
            onChange={(event) => update({ q: event.target.value })}
            placeholder="Поиск по тексту, автору, экрану"
          />
        </div>
        <label className="uic-field">
          <span>Статус</span>
          <select value={status} onChange={(event) => update({ status: event.target.value, shotsOnly: false })}>
            <option>Все</option>
            {STATUS_ORDER.map((value) => (
              <option key={value} value={value}>
                {labels.statuses[value]}
              </option>
            ))}
          </select>
        </label>
        <label className="uic-field">
          <span>Экран</span>
          <select value={screen} onChange={(event) => update({ screen: event.target.value })}>
            <option>Все</option>
            {screens.map(([route, title]) => (
              <option key={route} value={route}>
                {title}
              </option>
            ))}
          </select>
        </label>
        {channels.length > 1 && (
          <label className="uic-field">
            <span>Канал</span>
            <select value={channel} onChange={(event) => update({ channel: event.target.value })}>
              <option>Все</option>
              {channels.map(([value, title]) => (
                <option key={value} value={value}>
                  {title}
                </option>
              ))}
            </select>
          </label>
        )}
        {dates.length > 1 && (
          <label className="uic-field">
            <span>День</span>
            <select value={date} onChange={(event) => update({ date: event.target.value })}>
              <option value="">Все</option>
              {dates.map((value) => (
                <option key={value} value={value}>
                  {formatDate(value)}
                </option>
              ))}
            </select>
          </label>
        )}
        {hasFilters(filters) && (
          <button type="button" className="uic-btn uic-btn-small" onClick={resetFilters}>
            Сбросить фильтры
          </button>
        )}
        <span className="uic-toolbar-info">
          Найдено: {rows.length}
          {rows.length !== library.data.length ? ` из ${library.data.length}` : ""}
        </span>
      </div>

      <div className="uic-registry-scroll">
        <div className="uic-cards">
          {rows.map((item) => (
            <CommentCard
              key={item.id}
              item={item}
              onChanged={library.reload}
              canEdit={!!user.isAdmin}
              highlighted={item.id === targetId}
            />
          ))}
          {rows.length === 0 && (
            <div className="uic-empty">
              {library.loading
                ? "Загружаем замечания…"
                : library.error || (library.data.length === 0 ? labels.emptyRegistry : (
                  <>
                    <div>
                      {filterSummary
                        ? `По фильтрам ничего не найдено: ${filterSummary}.`
                        : "По фильтрам ничего не найдено."}
                    </div>
                    <button type="button" className="uic-btn uic-btn-small" onClick={resetFilters}>
                      Сбросить фильтры
                    </button>
                  </>
                ))}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

function SummaryCard({
  label,
  value,
  tone,
  active,
  onClick,
}: {
  label: string;
  value: number;
  tone?: "warn" | "accent" | "ok" | "muted";
  active?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className={`uic-summary-card is-clickable${tone ? ` is-${tone}` : ""}${active ? " is-active" : ""}`}
      onClick={onClick}
      aria-pressed={!!active}
      title={`Показать: ${label.toLowerCase()}`}
    >
      <span>{label}</span>
      <strong>{value}</strong>
    </button>
  );
}

const formatStamp = (value: string) => {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("ru-RU", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
};

const formatDate = (value: string) => {
  if (!value) return "";
  const [year, month, day] = value.split("-");
  return year && month && day ? `${day}.${month}.${year}` : value;
};

function CommentCard({
  item,
  onChanged,
  canEdit,
  highlighted,
}: {
  item: UiComment;
  onChanged: () => void;
  canEdit: boolean;
  highlighted?: boolean;
}) {
  const { api, labels, screenHref, commentHref } = useUiCommentsConfig();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [statusDraft, setStatusDraft] = useState<UiCommentStatus>(item.status);
  const [resolution, setResolution] = useState(item.resolution || "");
  const [copied, setCopied] = useState(false);
  const shot = item.hasScreenshot && api.screenshotUrl ? api.screenshotUrl(item.id) : "";

  const copyLink = async () => {
    const url = new URL(commentHref(item), window.location.href).href;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2500);
    } catch {
      window.prompt("Скопируйте ссылку", url);
    }
  };

  const save = async () => {
    if (busy || !api.update) return;
    setBusy(true);
    setError("");
    try {
      await api.update(item.id, { status: statusDraft, resolution });
      onChanged();
      notifyUiCommentsChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось сохранить замечание");
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (busy || !api.remove) return;
    const cleaned = item.text.trim().replace(/\s+/g, " ");
    const preview = cleaned.slice(0, 80);
    const question = preview
      ? `Удалить замечание «${preview}${cleaned.length > 80 ? "…" : ""}» безвозвратно?`
      : "Удалить замечание безвозвратно?";
    if (!window.confirm(question)) return;
    setBusy(true);
    setError("");
    try {
      await api.remove(item.id);
      onChanged();
      notifyUiCommentsChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось удалить замечание");
    } finally {
      setBusy(false);
    }
  };

  return (
    <article
      className={`uic-card is-${item.status}${highlighted ? " is-target" : ""}`}
      data-comment-id={item.id}
    >
      <div className="uic-card-head">
        <span className={`uic-status is-${item.status}`}>{labels.statuses[item.status] || item.status}</span>
        <span className="uic-author">{item.author || item.authorUsername || "Пользователь"}</span>
        {item.role && <span className="uic-muted uic-small">{item.role}</span>}
        <span className="uic-muted uic-small">{formatStamp(item.createdAt)}</span>
        <span className="uic-grow" />
        <a className="uic-link" href={screenHref(item)} title="Открыть экран с этим замечанием">
          {item.routeTitle || item.route || "Экран"}
        </a>
        <span className="uic-mono uic-muted uic-small">{item.id}</span>
        <button
          type="button"
          className="uic-card-link"
          onClick={() => void copyLink()}
          title="Ссылка на замечание — для чата и агента"
        >
          {copied ? "Скопировано" : "Ссылка"}
        </button>
        {canEdit && api.remove && (
          <button
            type="button"
            className="uic-card-link uic-card-remove"
            onClick={() => void remove()}
            disabled={busy}
            title="Удалить замечание безвозвратно"
          >
            Удалить
          </button>
        )}
      </div>

      {error && <div className="uic-error uic-card-error">{error}</div>}

      <div className={`uic-card-text${item.text ? "" : " uic-muted"}`}>
        {item.text || labels.noText}
      </div>

      <div className="uic-card-meta">
        {item.channelName && <span className="uic-tag">{item.channelName}</span>}
        {item.date && <span className="uic-tag uic-mono">{formatDate(item.date)}</span>}
        {item.route && <span className="uic-tag uic-mono">{item.route}</span>}
        {item.viewportWidth > 0 && (
          <span className="uic-muted uic-small">
            {item.viewportWidth}×{item.viewportHeight}
          </span>
        )}
      </div>

      {shot && (
        <figure className="uic-shot">
          <a href={shot} target="_blank" rel="noreferrer" title="Открыть снимок в полном размере">
            <img src={shot} alt={`Снимок экрана ${item.routeTitle || item.route}`} decoding="async" />
          </a>
        </figure>
      )}

      {item.resolution && (
        <div className="uic-resolution">
          <strong>Ответ{item.resolvedBy ? ` · ${item.resolvedBy}` : ""}</strong>
          <div>{item.resolution}</div>
        </div>
      )}
      {item.resolvedAt && <div className="uic-muted uic-small">Закрыто: {formatStamp(item.resolvedAt)}</div>}

      {canEdit && api.update && (
        <details className="uic-admin">
          <summary>Статус и ответ</summary>
          <div className="uic-admin-body">
            <label className="uic-field">
              <span>Статус</span>
              <select
                value={statusDraft}
                onChange={(event) => setStatusDraft(event.target.value as UiCommentStatus)}
              >
                {STATUS_ORDER.map((value) => (
                  <option key={value} value={value}>
                    {labels.statuses[value]}
                  </option>
                ))}
              </select>
            </label>
            <textarea
              className="uic-input uic-textarea"
              rows={3}
              value={resolution}
              onChange={(event) => setResolution(event.target.value)}
              placeholder="Что сделали или почему отклонили — текст увидят операторы"
            />
            <div className="uic-admin-actions">
              <span className="uic-grow" />
              <button className="uic-btn uic-btn-primary" onClick={() => void save()} disabled={busy}>
                {busy ? "Сохраняем…" : "Сохранить"}
              </button>
            </div>
          </div>
        </details>
      )}
    </article>
  );
}
