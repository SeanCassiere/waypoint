/** @jsxImportSource hono/jsx */
import {
  isMarkdown,
  isTextMime,
  normalizeMime,
  type ManifestFileEntry,
  type RevisionChanges,
} from "@waypoint/core";
import { viewKind } from "@waypoint/render";
import { icon, isStageImage } from "@waypoint/ui";
import { raw } from "hono/html";
import type { Child } from "hono/jsx";

import type { Health, HealthItem } from "../health.ts";
import { shellPath } from "../viewer-paths.ts";
import { bytes, changesTitle, plural } from "./format.ts";
import {
  elsewhereModel,
  hereRows,
  pillModel,
  retryTarget,
  type PillModel,
  type NotePart,
  type PopRow,
} from "./health-scope.ts";
import { chipText, seesLine, type StripModel, type StripStep } from "./health-words.ts";
import type { Lineage } from "./lineage.ts";
import { formatTime, fullDate, historyDay, type TimeFormat } from "./timefmt.ts";
import { treeOf, type TreeNode } from "./tree-order.ts";

export function LogoMark(props: { size?: number }) {
  const size = props.size ?? 22;
  return (
    <svg class="wmark" width={size} height={size} viewBox="0 0 64 64" aria-hidden="true">
      <rect width="64" height="64" rx="15" />
      <path d="M14 20l10 26 8-17 8 17 10-26" />
    </svg>
  );
}
/** A revision state's glyph (D78): the one vocabulary for spines, notices, the health pill and state
 *  words. `done` is a filled node, `pending` a dashed amber ring, `failed` a ringed red dot; `ring`
 *  is the health pill's elsewhere mark (D71: a fill is here, a ring is elsewhere), red, or amber
 *  and dashed with `pending`. Decorative: the words beside it say the state. */
export type GlyphKind = "done" | "pending" | "failed" | "ring" | "ring-pending";
export function StateGlyph(props: { kind: GlyphKind }) {
  const cls = props.kind === "ring-pending" ? "ring pending" : props.kind;
  return <span class={`lb-g ${cls}`} aria-hidden="true" />;
}
/** State words: a glyph (the class's ::before) and coloured words, never a pill. `ok` (synced, an
 *  ink node), `p` (uploading or stalled), `f` (failed), `w` (waiting). */
export function StateWords(props: { tone: "ok" | "p" | "f" | "w"; children: Child }) {
  return <span class={`sc ${props.tone}`}>{props.children}</span>;
}
/** A dialog's consequence band (public, or destructive with `.dlg.danger`): the icon, then the
 *  title and the one-line consequence. A dialog without one puts its `h2` first in `.bd`, which
 *  the component CSS draws as the same header row. */
export function DialogBand(props: {
  icon: "globe" | "alert";
  titleId: string;
  title: Child;
  /** The consequence's id, for a dialog that names it in `aria-describedby`. */
  descId?: string;
  children?: Child;
}) {
  return (
    <div class="band">
      {raw(icon(props.icon, "xl"))}
      <div>
        <h2 id={props.titleId}>{props.title}</h2>
        {props.children ? <p id={props.descId}>{props.children}</p> : null}
      </div>
    </div>
  );
}
export function Spinner() {
  return <span class="spin" aria-hidden="true" />;
}
/** A `<time>` with UTC fallback text; the client rewrites it in the browser's locale. */
export function Time(props: { at: number; fmt?: TimeFormat; now: number }) {
  const fmt = props.fmt ?? "clock";
  return (
    <time
      datetime={new Date(props.at).toISOString()}
      data-fmt={fmt}
      title={`${fullDate(props.at, true)} UTC`}
    >
      {formatTime(props.at, fmt, props.now, true)}
    </time>
  );
}
export function Chg(props: { changes: RevisionChanges | null | undefined; unit?: string }) {
  const changes = props.changes;
  if (!changes) return null;
  // Each part: the glyph for the eye, hidden words for a screen reader ("changed" = modified).
  const kinds = [
    ["m", "~", changes.modified, "changed"],
    ["a", "+", changes.added, "added"],
    ["rm", "−", changes.removed, "removed"],
  ] as const;
  const parts: Child[] = kinds.flatMap(([cls, glyph, count, word]) =>
    count
      ? [
          <>
            <span class={cls} aria-hidden="true">
              {glyph}
              {count}
            </span>
            <span class="vh">
              {plural(count, "file")} {word}
            </span>
          </>,
        ]
      : [],
  );
  if (!parts.length) return null;
  return (
    <span class="chg" title={changesTitle(changes)}>
      {parts.map((part, index) => (
        <>
          {index ? " " : ""}
          {part}
        </>
      ))}
      {props.unit ? ` ${props.unit}` : ""}
    </span>
  );
}

export function HealthPill(props: { health: Health }) {
  const { health } = props;
  const pill = pillModel(health);
  return (
    <button
      type="button"
      class={`health ${pill.tone}`}
      popovertarget="health-pop"
      aria-label={pill.name}
      data-health={health.state}
      data-scope={pill.scope ?? undefined}
    >
      <PillMark pill={pill} health={health} />
      <span class="lbl">{pill.label}</span>
      {pill.mid !== null ? (
        <span class="mid" aria-hidden="true">
          {pill.mid}
        </span>
      ) : null}
      {pill.short !== pill.label ? (
        <span class="short" aria-hidden="true">
          {pill.short}
        </span>
      ) : null}
    </button>
  );
}
/** The pill's state mark: the ok and sync-off icons, else the state's glyph (a ring elsewhere). */
function PillMark(props: { pill: PillModel; health: Health }) {
  const { pill } = props;
  if (pill.tone === "away")
    return <StateGlyph kind={pill.icon === "alert" ? "ring" : "ring-pending"} />;
  if (pill.tone === "failed") return <StateGlyph kind="failed" />;
  if (pill.tone === "pending") return <StateGlyph kind="pending" />;
  return raw(icon(pill.icon));
}
function healthSummary(health: Health): string {
  const summaries: Record<Health["state"], string> = {
    blocked: "Sync is blocked",
    failed: `${plural(health.failed.length, "revision")} failed to sync`,
    offline: "Can't reach the cloud. Writes are queued here.",
    off: "Cloud sync is off on this writer",
    stalled: `${plural(health.stalled.length, "revision")} stalled`,
    uploading: `${plural(health.pending.length, "revision")} uploading`,
    synced: "Everything is synced",
  };
  return summaries[health.state];
}
export function revisionHref(item: { collection_public_id: string | null; public_id: string }) {
  return item.collection_public_id
    ? shellPath(item.collection_public_id, item.public_id, "", true)
    : "/status";
}
/** Up to three "{title} #6" links, then "+N more". */
function RevisionLinks(props: { items: readonly HealthItem[] }) {
  const { items } = props;
  return (
    <>
      {items.slice(0, 3).map((item, index) => (
        <>
          {index ? ", " : ""}
          <a href={revisionHref(item)}>
            {item.collection_title ?? "Untitled"} #{item.display_number ?? "?"}
          </a>
        </>
      ))}
      {items.length > 3 ? ` +${items.length - 3} more` : ""}
    </>
  );
}
/** One popover row: an icon, a bold first line (after the linked title), a muted second line. */
function PopRowItem(props: { row: PopRow; now: number }) {
  const { row, now } = props;
  return (
    <li class={row.tone}>
      {row.tone === "ok" ? (
        raw(icon(row.icon))
      ) : (
        <StateGlyph kind={row.tone === "f" ? "failed" : "pending"} />
      )}
      <span>
        <b>
          {row.item ? (
            <>
              <a href={revisionHref(row.item)}>{row.item.collection_title ?? "Untitled"}</a>{" "}
            </>
          ) : null}
          {row.head}
        </b>
        {row.note.length ? (
          <small>
            {row.note.map((part: NotePart) =>
              typeof part === "string" ? part : <Time at={part.at} fmt={part.fmt} now={now} />,
            )}
          </small>
        ) : null}
      </span>
    </li>
  );
}
/** A popover Retry over `items` (FD3's data-n and data-title when they name one revision). */
function PopRetry(props: { items: readonly HealthItem[] }) {
  const target = retryTarget(props.items);
  return (
    <button
      type="button"
      class="btn sm"
      popovertarget="health-pop"
      popovertargetaction="hide"
      data-action="retry"
      data-ids={target.ids}
      data-n={target.n}
      data-title={target.title}
    >
      {target.text}
    </button>
  );
}
/** On collection pages (OW-10b): This collection, Elsewhere on this writer, then the writer. */
function ScopedHealth(props: { health: Health; now: number; host: string }) {
  const { health, now } = props;
  const scope = health.scope;
  const pub = scope?.collectionPub;
  const failedHere = health.failed.filter((item) => item.collection_public_id === pub);
  const history = scope?.revisions !== null && scope?.revisions !== undefined;
  const away = elsewhereModel(health, now);
  return (
    <>
      <section class="hp" aria-labelledby="hp-here">
        <h3 id="hp-here">This collection</h3>
        <ul class="hrows">
          {hereRows(health, now).map((row) => (
            <PopRowItem row={row} now={now} />
          ))}
        </ul>
        {failedHere.length || history ? (
          <div class="acts">
            {failedHere.length ? <PopRetry items={failedHere} /> : null}
            {history ? (
              <a
                class="btn sm ghost"
                href="?panel=history"
                data-action="panel-tab"
                data-tab="history"
              >
                History
              </a>
            ) : null}
          </div>
        ) : null}
      </section>
      <section class="hp" aria-labelledby="hp-else">
        <h3 id="hp-else">Elsewhere on this writer</h3>
        <ul class="hrows">
          {away.rows.map((row) => (
            <PopRowItem row={row} now={now} />
          ))}
          {away.more ? (
            <li class="more">
              <a href="/status">+{away.more} more on Status</a>
            </li>
          ) : null}
        </ul>
        {away.trouble.length ? (
          <div class="acts">
            <a class="btn sm" href="/status">
              Open Status
            </a>
            {away.failed.length ? <PopRetry items={away.failed} /> : null}
          </div>
        ) : null}
      </section>
      {health.blockedReason || health.cloudError ? (
        <dl class="kv">
          {health.blockedReason ? (
            <>
              <dt>Reason</dt>
              <dd class="mono">{health.blockedReason}</dd>
            </>
          ) : null}
          {health.cloudError ? (
            <>
              <dt>Last error</dt>
              <dd class="mono">{health.cloudError}</dd>
            </>
          ) : null}
        </dl>
      ) : null}
      <p class="hpw">
        {"Last cloud sync "}
        {!health.syncEnabled ? (
          "off"
        ) : health.cloudLastOkAt === null ? (
          "not yet"
        ) : (
          <Time at={health.cloudLastOkAt} fmt="ago" now={now} />
        )}
        {", "}
        <span class="mono">
          {props.host}, {health.environment}
        </span>
        {". "}
        <a href="/status">Status</a>
      </p>
    </>
  );
}
export function HealthPopover(props: { health: Health; now: number; host: string }) {
  const { health, now } = props;
  if (health.scope)
    return (
      <div id="health-pop" class="pop2" popover="auto" role="dialog" aria-label="Writer status">
        <div class="mbox">
          <ScopedHealth health={health} now={now} host={props.host} />
        </div>
      </div>
    );
  // Uploading or waiting: the pending revisions that aren't stalled (those have their own row).
  const moving = health.pending.filter((item) => item.sync !== "stalled");
  const oldest = moving.reduce<number | null>(
    (at, item) => (at === null || item.created_at < at ? item.created_at : at),
    null,
  );
  // The state's glyph, or the ok and sync-off icons coloured by their tone class (VS-03's pins).
  const mark =
    health.state === "failed" || health.state === "blocked" ? (
      <StateGlyph kind="failed" />
    ) : health.state === "uploading" || health.state === "stalled" || health.state === "offline" ? (
      <StateGlyph kind="pending" />
    ) : (
      raw(health.state === "off" ? icon("dot", "off") : icon("okcircle", "ok"))
    );
  return (
    <div id="health-pop" class="pop2" popover="auto" role="dialog" aria-label="Writer status">
      <div class="mbox">
        <div class="big">
          {mark}
          {healthSummary(health)}
        </div>
        <dl class="kv">
          {health.blockedReason ? (
            <>
              <dt>Reason</dt>
              <dd class="mono">{health.blockedReason}</dd>
            </>
          ) : null}
          {health.failed.length ? (
            <>
              <dt>Failed</dt>
              <dd>
                <RevisionLinks items={health.failed} />
              </dd>
            </>
          ) : null}
          {health.stalled.length ? (
            <>
              <dt>Stalled</dt>
              <dd>
                <RevisionLinks items={health.stalled} />
              </dd>
            </>
          ) : null}
          {moving.length ? (
            <>
              <dt>Uploading</dt>
              <dd>
                {plural(moving.length, "revision")}
                {oldest !== null ? (
                  <>
                    {", oldest "}
                    <Time at={oldest} fmt="ago" now={now} />
                  </>
                ) : null}
              </dd>
            </>
          ) : null}
          <dt>Last cloud sync</dt>
          <dd>
            {!health.syncEnabled ? (
              "off"
            ) : health.cloudLastOkAt === null ? (
              "not yet"
            ) : (
              <Time at={health.cloudLastOkAt} fmt="ago" now={now} />
            )}
          </dd>
          {health.cloudError ? (
            <>
              <dt>Last error</dt>
              <dd class="mono">{health.cloudError}</dd>
            </>
          ) : null}
          <dt>Writer</dt>
          <dd class="mono">
            {props.host}, {health.environment}
          </dd>
        </dl>
        <div class="acts">
          <a class="btn sm" href="/status">
            Open Status
          </a>
          {health.failed.length ? (
            <button
              type="button"
              class="btn sm"
              popovertarget="health-pop"
              popovertargetaction="hide"
              data-action="retry"
              data-ids={health.failed.map((item) => item.id).join(",")}
              data-n={
                health.failed.length === 1
                  ? (health.failed[0]?.display_number ?? undefined)
                  : undefined
              }
              data-title={
                health.failed.length === 1
                  ? (health.failed[0]?.collection_title ?? undefined)
                  : undefined
              }
            >
              Retry failed
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

const STEP_CLASS: Record<StripStep["word"], "ok" | "p" | "f" | "w"> = {
  synced: "ok",
  failed: "f",
  uploading: "p",
  stalled: "p",
  waiting: "w",
};
function StripChip(props: { step: StripStep }) {
  const { row, word, waitingFor } = props.step;
  return (
    <StateWords tone={STEP_CLASS[word]}>
      {word === "synced"
        ? `#${row.display_number} synced`
        : chipText(row.display_number, word, waitingFor)}
    </StateWords>
  );
}
const More = (props: { n: number; unit?: string }) =>
  props.n > 0 ? (
    <span class="scm">
      +{props.n} more{props.unit ? ` ${props.unit}` : ""}
    </span>
  ) : null;
/**
 * A collection's revision lines (OW-06b): the latest line from its newest synced revision to the
 * latest, then one line per fork point with the revisions that aren't synced. Lanes are an
 * owner-side view; only the sees line says what other machines and public links get.
 */
export function LineStrip(props: { model: StripModel; showSees?: boolean }) {
  const { model } = props;
  const latest = model.latest;
  // The synced step, then "+N more" older unsynced steps, then the newest unsynced ones.
  const chain: (StripStep | number)[] = latest
    ? [
        ...(latest.synced ? [latest.synced] : []),
        ...(latest.more ? [latest.more] : []),
        ...latest.unsynced,
      ]
    : [];
  return (
    <div class="lin2" role="group" aria-label="Revision lines">
      {latest ? (
        <div class="sline">
          <span class="lk">Latest line</span>
          <span class="lv">
            {chain.map((step, index) => (
              <>
                {index ? (
                  <span class="to" aria-hidden="true">
                    {raw(icon("chevronRight", "sm"))}
                  </span>
                ) : null}
                {typeof step === "number" ? <More n={step} /> : <StripChip step={step} />}
              </>
            ))}
            <span class="q">{latest.onN === null ? "latest" : `latest, on #${latest.onN}`}</span>
            {props.showSees === false ? null : <span class="q2">{seesLine(model)}</span>}
          </span>
        </div>
      ) : null}
      {model.branches.map((branch) => (
        <div class={latest ? "sline br" : "sline"}>
          <span class="lk">
            {!latest ? (
              "Revisions"
            ) : (
              <>
                {raw(icon("branch", "sm"))}
                {branch.offN === null ? "Separate branch" : `Branch off #${branch.offN}`}
              </>
            )}
          </span>
          <span class="lv">
            {branch.steps.map((step) => (
              <StripChip step={step} />
            ))}
            <More n={branch.more} />
            <span class="q">
              {!latest
                ? "nothing in this collection has synced"
                : branch.steps.some((step) => step.word === "failed")
                  ? "not in latest; nobody else sees it"
                  : "not in latest"}
            </span>
          </span>
        </div>
      ))}
      {model.moreBranches ? (
        <div class="sline br">
          <span class="lk" />
          <span class="lv">
            <More n={model.moreBranches} unit={model.moreBranches === 1 ? "branch" : "branches"} />
          </span>
        </div>
      ) : null}
    </div>
  );
}

export function isEmbeddable(mime: string): boolean {
  return isTextMime(mime) || mime.startsWith("image/") || mime === "application/pdf";
}
/** A data file: shown in the document frame but not a document to read (CSV, JSON, code, plain
 *  text, PDF, an image the stage doesn't take). Its page has a caption bar with Download, like an
 *  image's; Markdown and HTML documents keep Download in the More menu. */
export function isDataFile(mime: string): boolean {
  if (!isEmbeddable(mime) || isStageImage(mime) || isMarkdown(mime)) return false;
  try {
    return normalizeMime(mime) !== "text/html";
  } catch {
    return true;
  }
}
/** The caption's type: the text views' own kind chip ("CSV", "JSON", "TypeScript"), else "PDF" or
 *  the image subtype ("TIFF image"). */
export function fileKind(mime: string): string {
  let essence: string;
  try {
    essence = normalizeMime(mime);
  } catch {
    return mime;
  }
  if (essence === "application/pdf") return "PDF";
  if (essence.startsWith("image/")) return `${essence.slice(6).toUpperCase()} image`;
  return isTextMime(essence) ? viewKind(essence).label : essence;
}
/** What the caption shows for a data file, carried on its tree row so an in-shell switch can fill
 *  the caption without a request. */
export const captionData = (file: { size: number; mime: string }): Record<string, string> =>
  isDataFile(file.mime) ? { "data-size": bytes(file.size), "data-kind": fileKind(file.mime) } : {};
export type Glyph = "+" | "~" | "·";
export const glyphClass = (glyph: Glyph): string =>
  glyph === "+" ? "k a" : glyph === "~" ? "k m" : "k";
/** The word a tree mark reads as (NAV-09's vocabulary). */
const glyphLabel = (glyph: Glyph): string =>
  glyph === "+" ? "added" : glyph === "~" ? "changed" : "unchanged";

export interface TreeOptions {
  files: readonly ManifestFileEntry[];
  head: string;
  pub: string;
  rpub: string;
  pinned: boolean;
  current: string | null;
  glyphs: ReadonlyMap<string, Glyph> | null;
  galleryHref?: ((dir: string) => string) | undefined;
  /** A folder ("dir/") to open on load in place of the current file's (the gallery page). */
  reveal?: string | undefined;
}
const IMAGE = /^image\/(?:png|jpe?g|gif|webp|avif|svg\+xml)$/;
/** RX-04: the folder ("dir/") whose gallery shows this file or folder, with its image count, or
 *  null (root level, or fewer than 4 gallery images directly in that folder). `path` is a file
 *  path or a folder prefix ending in "/". Shared by the Files tree and the image stage. */
export function galleryDirFor(
  path: string,
  files: readonly { path: string; mime: string }[],
): { dir: string; images: number } | null {
  const dir = path.slice(0, path.lastIndexOf("/") + 1);
  if (dir === "") return null;
  let images = 0;
  for (const file of files)
    if (file.path.startsWith(dir) && !file.path.includes("/", dir.length) && IMAGE.test(file.mime))
      images++;
  return images >= 4 ? { dir, images } : null;
}
/**
 * File tree (spec §4.9, D72). Folders are <details>, listed before files at every level (the head
 * file stays first in its folder), and start collapsed except the ones holding the current file
 * (or `reveal`). Large manifests also get a filter; Expand all is the Files tab's tools row.
 */
export function FileTree(props: TreeOptions) {
  const root = treeOf(props.files, props.head);
  const large = props.files.length > 200;
  const current = props.current ?? "";
  const reveal = props.reveal ?? current;
  const fileRow = (file: ManifestFileEntry, prefix: string): Child => {
    const glyph = props.glyphs?.get(file.path) ?? "·";
    return (
      <a
        data-file={file.path}
        aria-current={file.path === current ? "page" : undefined}
        data-embed={isEmbeddable(file.mime) && !isStageImage(file.mime) ? undefined : "false"}
        {...captionData(file)}
        href={shellPath(props.pub, props.rpub, file.path, props.pinned, props.head)}
        title={file.path}
      >
        {/* The mark is shown, its word is read (OW-12a's FileCard pattern); with no compare base
            the "·" is decoration only. */}
        <span class={glyphClass(glyph)}>
          <span aria-hidden="true">{props.glyphs ? glyph : "·"}</span>
          {props.glyphs ? <span class="vh">{glyphLabel(glyph)}</span> : null}
        </span>
        <span class="nm">{file.path.slice(prefix.length)}</span>
        {file.path === props.head ? <span class="hd">head</span> : null}
      </a>
    );
  };
  const render = (node: TreeNode, prefix: string): Child => {
    // The folder's own files are exactly the ones galleryDirFor counts, so it scans only those.
    const gallery = prefix ? galleryDirFor(prefix, node.files) : null;
    // The head file is pinned first, above its siblings' folders (as in every mockup).
    const head = node.files[0]?.path === props.head ? node.files[0] : undefined;
    return (
      <>
        {props.galleryHref && gallery ? (
          <a class="gal" href={props.galleryHref(gallery.dir)}>
            <span class="k" aria-hidden="true">
              {raw(icon("grid", "sm"))}
            </span>
            <span class="nm">View as gallery ({gallery.images})</span>
          </a>
        ) : null}
        {head ? fileRow(head, prefix) : null}
        {node.folders.map(([name, child]) => {
          const path = `${prefix}${name}/`;
          return (
            <details open={reveal.startsWith(path)} data-dir={path}>
              <summary>
                {raw(icon("chevronDown", "sm"))}
                {name}
              </summary>
              <div>{render(child, path)}</div>
            </details>
          );
        })}
        {node.files.filter((file) => file !== head).map((file) => fileRow(file, prefix))}
      </>
    );
  };
  return (
    <>
      {large ? (
        <input
          class="filter"
          type="search"
          placeholder={`Filter ${props.files.length} files`}
          aria-label="Filter files"
          data-filter
        />
      ) : null}
      <div class="tree" role="group" aria-label="Files">
        {render(root, "")}
      </div>
    </>
  );
}

export interface TimelineRow {
  id: string;
  public_id: string;
  parent_revision_id: string | null;
  display_number: number;
  message: string | null;
  created_at: number;
  sync_state: "pending" | "committed" | "synced" | "failed";
  host: string | null;
  changes: RevisionChanges | undefined;
  last_error?: string | null | undefined;
  progress?: string | undefined;
}
/** A History row's node on the spine (Logbook): filled when synced, a dashed amber ring while
 *  uploading, a ringed red dot when failed; `here` circles the revision on screen. Decorative: the
 *  row's state words say it. */
export function RevisionNode(props: { state: TimelineRow["sync_state"]; here: boolean }) {
  const kind = props.state === "failed" ? "failed" : props.state === "pending" ? "pending" : "done";
  return <span class={`lb-n ${kind}${props.here ? " here" : ""}`} aria-hidden="true" />;
}
/** Timeline (spec §4.10, Logbook): an <ol>, newest first, in display order, kept as a log on one
 *  spine. Each row is a time and #n column (the #n is the row's one link, stretched over it), a
 *  node, the message and one meta line (state words, the branch in words, host and tally). A day
 *  row starts each calendar day; it is decorative, as each row's time column names its day for
 *  AT. The server draws the days in UTC and client/history-days.ts redraws them locally. */
export function Timeline(props: {
  rows: readonly TimelineRow[];
  pub: string;
  currentId: string | null;
  latestId: string | null;
  /** The newest synced revision, which Latest links show, when it isn't the latest (NAV-09):
   *  its row says "public sees". */
  publicSeesId?: string | null;
  now: number;
  path: string;
  compact?: boolean;
  changesHref?: ((row: TimelineRow, base: TimelineRow) => string) | undefined;
  byId: ReadonlyMap<string, TimelineRow>;
  /** Shell state the revision links keep (for example "panel=history"). */
  query?: string | undefined;
  lineage: Lineage<TimelineRow>;
  labelledBy: string;
  /** Row ids are `{p}-<pub>` (link), `{p}m-<pub>` (message) and `{p}b-<pub>` (branch words). */
  idPrefix?: string;
  /** History's compare mode (NAV-10): a tick column and a note slot per row. Keyed by public ID;
   *  `on` renders the ticks checked, the notes filled and the row links inert. */
  compare?: {
    on: boolean;
    picked: ReadonlySet<string>;
    notes: ReadonlyMap<string, string>;
    inRange: ReadonlySet<string>;
  };
}) {
  const search = [props.path ? "fallback=head" : "", props.query ?? ""].filter(Boolean).join("&");
  const p = props.idPrefix ?? "rv";
  const cmp = props.compare;
  let lastDay = "";
  return (
    <ol class="tl lb-log" aria-labelledby={props.labelledBy} data-days>
      {props.rows.map((row) => {
        const parent = row.parent_revision_id ? props.byId.get(row.parent_revision_id) : undefined;
        const onLine = props.lineage.onLine.has(row.id);
        const current = row.id === props.currentId;
        const href = `${shellPath(props.pub, row.public_id, props.path, true)}${search ? `?${search}` : ""}`;
        const state = row.sync_state;
        const link = `${p}-${row.public_id}`;
        const note = cmp?.on ? cmp.notes.get(row.public_id) : undefined;
        const day = historyDay(row.created_at, props.now, true);
        const newDay = day.key !== lastDay;
        lastDay = day.key;
        const tally = row.changes
          ? row.changes.added + row.changes.modified + row.changes.removed > 0
          : false;
        // The current revision gets "Changes from #K" whatever its state (spec §4.10).
        const changes =
          !props.compact && current && parent && props.changesHref ? (
            <a class="btn sm" href={props.changesHref(row, parent)} aria-describedby={link}>
              Changes from #{parent.display_number}
            </a>
          ) : null;
        return (
          <>
            {newDay ? <DayRow word={day.word} date={day.date} /> : null}
            <li
              class={`rv${state === "pending" ? " pending" : state === "failed" ? " failed" : ""}${row.parent_revision_id ? "" : " root"}${cmp?.on && cmp.inRange.has(row.public_id) ? " inr" : ""}`}
              aria-current={current ? "true" : undefined}
              data-rev={row.public_id}
              data-n={String(row.display_number)}
              data-parent={parent?.public_id ?? ""}
              data-line={onLine ? "1" : "0"}
              data-state={state}
              data-at={String(row.created_at)}
            >
              <span class="lb-t">
                <span class="vh" data-day-words>
                  {day.word} {day.date},{" "}
                </span>
                <Time at={row.created_at} fmt="time" now={props.now} />
                <a
                  class="rvl"
                  id={link}
                  href={href}
                  aria-describedby={`${p}m-${row.public_id}${onLine ? "" : ` ${p}b-${row.public_id}`}`}
                  inert={cmp?.on ? true : undefined}
                >
                  <b>#{row.display_number}</b>
                </a>
              </span>
              <RevisionNode state={state} here={current} />
              <span class="lb-c">
                <span class="msg" id={`${p}m-${row.public_id}`}>
                  {row.message ?? "No message"}
                </span>
                <span class="lb-meta">
                  {state === "failed" ? (
                    <span class="chip failed">failed</span>
                  ) : state === "pending" ? (
                    <span class="chip pending">
                      uploading{row.progress ? ` ${row.progress}` : ""}
                    </span>
                  ) : current ? (
                    <span class="chip ink">{row.id === props.latestId ? "latest" : "viewing"}</span>
                  ) : row.id === props.latestId ? (
                    <span class="chip">latest</span>
                  ) : null}
                  {props.publicSeesId && row.id === props.publicSeesId ? (
                    <span class="chip public">{raw(icon("globe", "sm"))}public sees</span>
                  ) : null}
                  {onLine ? null : (
                    <span class="br" id={`${p}b-${row.public_id}`}>
                      {props.lineage.branchPoint(row.id) && parent
                        ? `on #${parent.display_number}, not in latest`
                        : "separate history, not in latest"}
                    </span>
                  )}
                  {row.host || tally ? (
                    <span class="who">
                      {row.host ? <span class="host">{row.host}</span> : null}
                      {row.host && tally ? ", " : null}
                      <Chg changes={row.changes} />
                    </span>
                  ) : null}
                </span>
                {cmp ? (
                  <span class="cmpnote" data-cmp-note hidden={!note}>
                    {note ?? ""}
                  </span>
                ) : null}
                {!props.compact && state === "failed" && row.last_error ? (
                  <span class="err">{row.last_error}</span>
                ) : null}
                {props.compact ? (
                  current && parent && props.changesHref ? (
                    <span class="acts">
                      <a
                        class="btn sm"
                        href={props.changesHref(row, parent)}
                        aria-describedby={link}
                      >
                        Changes
                      </a>
                    </span>
                  ) : null
                ) : state === "failed" ? (
                  <span class="acts">
                    {changes}
                    <button
                      type="button"
                      class="btn sm"
                      data-action="retry"
                      data-ids={row.id}
                      aria-describedby={link}
                      data-n={row.display_number}
                    >
                      Retry
                    </button>
                    <button
                      type="button"
                      class="btn sm danger"
                      data-action="drop"
                      data-id={row.id}
                      aria-describedby={link}
                      data-n={row.display_number}
                    >
                      Drop…
                    </button>
                    <a class="btn sm ghost" href={`/status#${row.id}`} aria-describedby={link}>
                      Details
                    </a>
                  </span>
                ) : state === "pending" ? (
                  <span class="acts">
                    {changes}
                    <button
                      type="button"
                      class="btn sm danger"
                      data-action="drop"
                      data-id={row.id}
                      aria-describedby={link}
                      data-n={row.display_number}
                    >
                      Drop…
                    </button>
                  </span>
                ) : changes ? (
                  <span class="acts">{changes}</span>
                ) : null}
              </span>
              {cmp ? (
                <label class="pick">
                  <input
                    type="checkbox"
                    name="r"
                    value={row.public_id}
                    aria-labelledby={`${link} ${p}m-${row.public_id}`}
                    checked={cmp.on && cmp.picked.has(row.public_id)}
                  />
                </label>
              ) : null}
            </li>
          </>
        );
      })}
    </ol>
  );
}
/** A History day row: the day in words and its date (decorative; see Timeline). */
export function DayRow(props: { word: string; date: string }) {
  return (
    <li class="lb-day" aria-hidden="true">
      <b>{props.word}</b> <span>{props.date}</span>
    </li>
  );
}
