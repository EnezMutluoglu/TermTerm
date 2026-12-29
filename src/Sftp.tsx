import { tr } from "./i18n";
import { useState, useEffect, useRef, memo } from "react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open } from "@tauri-apps/plugin-dialog";
import {
  Folder,
  File,
  ArrowUp,
  ArrowRight,
  ArrowLeft,
  RefreshCw,
  FolderPlus,
  ArrowDownToLine,
  Upload,
  HardDrive,
  Server,
  X,
  CheckCircle2,
  RotateCcw,
  Trash2,
  Copy,
  Pencil,
  Info,
} from "lucide-react";
import { call, errorText, desktop } from "./api";
import { Modal, Field, Busy, Check } from "./components";
import type { Entity, FileEntry, Endpoint } from "./types";
import ContextMenu, {
  menuPosition,
  type MenuPosition,
  type MenuAction,
} from "./ContextMenu";
import { copyText } from "./clipboard";
import SftpHostPicker from "./SftpHostPicker";
import "./sftp-host-picker.css";
type Pane = {
  endpoint: Endpoint;
  entries: FileEntry[];
  selected: string[];
  loading: boolean;
  error: string;
};
type Transfer = {
  id: string;
  name: string;
  source: Endpoint;
  dest: Endpoint;
  target: { pane: number; epoch: number };
  state:
    | "queued"
    | "running"
    | "paused"
    | "cancelling"
    | "cancelled"
    | "done"
    | "skipped"
    | "error";
  bytes: number;
  total: number;
  error?: string;
  skipped?: number;
};
type Conflict = { id: string; transferId: string; source: Endpoint; dest: Endpoint };
type Edit = { id: string; path: string; name: string; target: Transfer["target"]; remote: Endpoint };
const bytes = (n: number) =>
  n < 1024
    ? `${n} B`
    : n < 1048576
      ? `${(n / 1024).toFixed(1)} KB`
      : `${(n / 1048576).toFixed(1)} MB`;
const join = (e: Endpoint, name: string) =>
  e.connection === "local" && /^(?:[A-Za-z]:|\\\\)/.test(e.path)
    ? `${e.path.replace(/[\\/]$/, "")}\\${name}`
    : `${e.path.replace(/\/$/, "")}/${name}`;
function Sftp({
  records,
  home,
  notify,
  visible = true,
  openRequest,
  connectRemote,
}: {
  visible?: boolean;
  records: Entity[];
  home: string;
  notify: (s: string) => void;
  openRequest?: { hostId: string; key: number } | null;
  connectRemote?: (id: string, hostId: string) => Promise<string>;
}) {
  const [panes, setPanes] = useState<Pane[]>([
    {
      endpoint: { connection: "local", path: home },
      entries: [],
      selected: [],
      loading: false,
      error: "",
    },
    {
      endpoint: { connection: "", path: "" },
      entries: [],
      selected: [],
      loading: false,
      error: "",
    },
  ]);
  const [paths, setPaths] = useState([home, ""]);
  const [hosts, setHosts] = useState(["local", ""]);
  const [recentHosts, setRecentHosts] = useState<string[]>([]);
  const [queue, setQueue] = useState<Transfer[]>([]);
  const [edits, setEdits] = useState<Edit[]>([]);
  const [editConflict, setEditConflict] = useState<Edit | null>(null);
  const [editPending, setEditPending] = useState(false);
  const [conflicts, setConflicts] = useState<Conflict[]>([]);
  const conflictRef = useRef(conflicts);
  const skipped = useRef(new Map<string, number>());
  const [hidden, setHidden] = useState(false);
  const [context, setContext] = useState<{
    position: MenuPosition;
    title: string;
    actions: MenuAction[];
  } | null>(null);
  const requested = useRef<number | undefined>(undefined);
  const [action, setAction] = useState<{
    pane: number;
    type: string;
    entry?: FileEntry;
    entries?: FileEntry[];
    endpoint?: Endpoint;
  } | null>(null);
  const [value, setValue] = useState("");
  const epochs = useRef([0, 0]);
  const live = useRef(true);
  const active = useRef(new Set<string>());
  const cancelled = useRef(new Set<string>());
  const queueRef = useRef(queue);
  queueRef.current = queue;
  const actionBusy = useRef(false);
  const drag = useRef<{
    pointerId: number;
    pane: number;
    entry: FileEntry;
    endpoint: Endpoint;
    x: number;
    y: number;
    moved: boolean;
  } | null>(null);
  const suppressClick = useRef(false);
  const [dragging, setDragging] = useState(false);
  const [actionPending, setActionPending] = useState(false);
  const [uploadPending, setUploadPending] = useState<number | null>(null);
  const dropRef = useRef<(i: number, paths: string[]) => Promise<void>>(
    async () => {},
  );
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const paneRef = useRef(panes);
  paneRef.current = panes;
  const patch = (i: number, p: Partial<Pane>) => {
    paneRef.current = paneRef.current.map((old, n) =>
      n === i ? { ...old, ...p } : old,
    );
    setPanes(paneRef.current);
  };
  function targetValid(target: Transfer["target"], dest: Endpoint, name: string) {
    const pane = paneRef.current[target.pane];
    return live.current && visibleRef.current && epochs.current[target.pane] === target.epoch &&
      !pane.loading && !pane.error && pane.endpoint.connection === dest.connection &&
      join(pane.endpoint, name) === dest.path;
  }
  async function answerConflict(conflict: Conflict, decision: "replace" | "skip" | "cancel") {
    if (!conflictRef.current.some(c => c.id === conflict.id)) return;
    conflictRef.current = conflictRef.current.filter(c => c.id !== conflict.id);
    setConflicts(conflictRef.current);
    const transfer = queueRef.current.find(t => t.id === conflict.transferId);
    if (!transfer || !active.current.has(transfer.id) || cancelled.current.has(transfer.id) ||
        !targetValid(transfer.target, transfer.dest, transfer.name)) decision = "cancel";
    try { await call("prompt_answer", { id: conflict.id, answers: [decision] }); }
    catch (e) { if (live.current) notify(errorText(e)); }
  }
  function cancelConflicts(id?: string) {
    for (const conflict of [...conflictRef.current])
      if (!id || conflict.transferId === id) void answerConflict(conflict, "cancel");
  }
  useEffect(() => {
    for (const conflict of [...conflictRef.current]) {
      const transfer = queueRef.current.find(t => t.id === conflict.transferId);
      if (!transfer || !targetValid(transfer.target, transfer.dest, transfer.name))
        void answerConflict(conflict, "cancel");
    }
    if (editConflict && !targetValid(editConflict.target, editConflict.remote, editConflict.name))
      setEditConflict(null);
  }, [panes, visible]);
  async function load(
    i: number,
    endpoint = paneRef.current[i].endpoint,
    localPath?: string,
  ) {
    if (!endpoint.connection || !live.current) return;
    const epoch = ++epochs.current[i];
    patch(i, { loading: true, error: "", endpoint, entries: [], selected: [] });
    setContext(null);
    setPaths((a) => a.map((p, n) => (n === i ? endpoint.path : p)));
    try {
      let fileName: string | null = null;
      if (endpoint.connection === "local" && localPath !== undefined) {
        const location = await call<{ path: string; fileName: string | null }>(
          "file_local_location",
          { path: localPath },
        );
        if (!live.current || epochs.current[i] !== epoch) return;
        endpoint = { connection: "local", path: location.path };
        fileName = location.fileName;
        patch(i, { endpoint });
        setPaths((a) => a.map((p, n) => (n === i ? endpoint.path : p)));
      }
      const entries = await call<FileEntry[]>("file_list", { endpoint });
      if (live.current && epochs.current[i] === epoch)
        patch(i, {
          entries,
          loading: false,
          selected: entries
            .filter((e) => e.name === fileName)
            .map((e) => e.path),
        });
    } catch (e) {
      if (live.current && epochs.current[i] === epoch)
        patch(i, { error: errorText(e), loading: false });
    }
  }
  useEffect(() => {
    live.current = true;
    if (home) void load(0, { connection: "local", path: home });
  }, [home]);
  useEffect(() => {
    if (visible && openRequest && requested.current !== openRequest.key) {
      requested.current = openRequest.key;
      void connect(1, openRequest.hostId);
    }
  }, [visible, openRequest?.key]);
  useEffect(() => {
    setContext(null);
    drag.current = null;
    setDragging(false);
  }, [visible, hosts, paths]);
  useEffect(() => {
    const cancelDrag = () => { drag.current = null; setDragging(false); };
    window.addEventListener("blur", cancelDrag);
    return () => window.removeEventListener("blur", cancelDrag);
  }, []);
  useEffect(() => {
    live.current = true;
    return () => {
      cancelConflicts();
      live.current = false;
      epochs.current = epochs.current.map((n) => n + 1);
      for (const id of active.current)
        void call("transfer_control", { id, action: "cancel" }).catch(() => {});
      for (const p of paneRef.current)
        if (p.endpoint.connection && p.endpoint.connection !== "local")
          void call("sftp_disconnect", { id: p.endpoint.connection }).catch(
            () => {},
          );
    };
  }, []);
  useEffect(() => {
    if (!desktop) return;
    const un = listen<{ id: string }>("sftp-closed", ({ payload }) => {
      if (!live.current || !payload.id || payload.id === "local") return;
      const message = tr("SFTP connection closed. Reconnect to continue.");
      paneRef.current.forEach((p, i) => {
        if (p.endpoint.connection !== payload.id) return;
        ++epochs.current[i];
        patch(i, {endpoint:{connection:"",path:""},entries:[],selected:[],loading:false,error:message});
        setPaths(values => values.map((value,n) => n === i ? "" : value));
        setContext(null);
        setAction(null);
      });
      for (const transfer of queueRef.current) {
        if ((transfer.source.connection === payload.id || transfer.dest.connection === payload.id) &&
            !["done","skipped","error","cancelled"].includes(transfer.state)) {
          cancelled.current.add(transfer.id);
          if (active.current.has(transfer.id))
            void call("transfer_control",{id:transfer.id,action:"cancel"}).catch(()=>{});
        }
      }
      setQueue(rows => rows.map(row => cancelled.current.has(row.id) && !["done","skipped","error","cancelled"].includes(row.state)
        ? {...row,state:"cancelled",error:message} : row));
    });
    return () => { void un.then(stop => stop()); };
  }, []);
  useEffect(() => {
    if (!desktop) return;
    const un = listen<{ id: string; transferred: number; total: number }>(
      "transfer-progress",
      ({ payload }) =>
        setQueue((q) =>
          q.map((t) =>
            t.id === payload.id
              ? { ...t, bytes: payload.transferred, total: payload.total }
              : t,
          ),
        ),
    );
    const states = listen<{
      id: string;
      state: Transfer["state"];
      error?: string;
    }>("transfer-state", ({ payload }) => {
      if (["cancelling", "cancelled", "done", "error"].includes(payload.state)) cancelConflicts(payload.id);
      setQueue((q) =>
        q.map((t) =>
          t.id === payload.id
            ? { ...t, state: payload.state === "done" && t.bytes === 0 && (skipped.current.get(t.id) ?? 0) > 0 ? "skipped" : payload.state, error: payload.error }
            : t,
        ),
      );
    });
    const summaries = listen<{ id: string; skipped: number }>("transfer-summary", ({ payload }) => {
      skipped.current.set(payload.id, payload.skipped);
      setQueue(rows => rows.map(t => t.id === payload.id
        ? { ...t, skipped: payload.skipped, state: t.state === "done" && t.bytes === 0 && payload.skipped > 0 ? "skipped" : t.state } : t));
    });
    const questions = listen<Conflict>("transfer-conflict", ({ payload }) => {
      if (!active.current.has(payload.transferId) || conflictRef.current.some(c => c.id === payload.id)) return;
      conflictRef.current = [...conflictRef.current, payload];
      setConflicts(conflictRef.current);
      const transfer = queueRef.current.find(t => t.id === payload.transferId);
      if (!transfer || !targetValid(transfer.target, transfer.dest, transfer.name))
        void answerConflict(payload, "cancel");
    });
    const drops = getCurrentWebview().onDragDropEvent(({ payload }) => {
      if (payload.type !== "drop" || !visibleRef.current) return;
      const element = document.elementFromPoint(
        payload.position.x / window.devicePixelRatio,
        payload.position.y / window.devicePixelRatio,
      );
      const panel = element?.closest<HTMLElement>("[data-file-pane]");
      if (panel)
        void dropRef.current(Number(panel.dataset.filePane), payload.paths);
      else notify(tr("Drop files on a connected remote panel."));
    });
    return () => {
      void un.then((f) => f());
      void states.then((f) => f());
      void summaries.then((f) => f());
      void questions.then((f) => f());
      void drops.then((f) => f());
    };
  }, []);
  async function connect(i: number, hostId: string) {
    const previous = paneRef.current[i].endpoint.connection;
    if (
      queueRef.current.some(
        (t) =>
          active.current.has(t.id) &&
          (t.source.connection === previous || t.dest.connection === previous),
      )
    ) {
      notify(tr("Finish or cancel transfers using this connection first."));
      return;
    }
    const epoch = ++epochs.current[i];
    setHosts((a) => a.map((h, n) => (i === n ? hostId : h)));
    // Clear the old endpoint immediately. A failed or pending new connection
    // must never leave old files/actions targeting a disconnected server.
    patch(i, {
      endpoint: { connection: "", path: "" },
      entries: [],
      selected: [],
      error: "",
      loading: false,
    });
    setPaths((a) => a.map((p, n) => (i === n ? "" : p)));
    if (previous && previous !== "local")
      void call("sftp_disconnect", { id: previous }).catch((e) =>
        notify(errorText(e)),
      );
    if (hostId === "local") {
      void load(i, { connection: "local", path: home });
      return;
    }
    if (!hostId) {
      patch(i, { endpoint: { connection: "", path: "" }, entries: [] });
      return;
    }
    patch(i, { loading: true, error: "" });
    const id = crypto.randomUUID();
    try {
      const path = connectRemote
        ? await connectRemote(id, hostId)
        : await call<string>("sftp_connect", { id, hostId });
      if (!live.current || epochs.current[i] !== epoch) {
        await call("sftp_disconnect", { id });
        return;
      }
      setRecentHosts((old) =>
        [hostId, ...old.filter((id) => id !== hostId)].slice(0, 50),
      );
      await load(i, { connection: id, path });
    } catch (e) {
      if (live.current && epochs.current[i] === epoch)
        patch(i, { loading: false, error: errorText(e) });
    }
  }
  async function control(t: Transfer, action: string) {
    if (t.state === "queued" && action === "cancel") {
      cancelled.current.add(t.id);
      setQueue((q) =>
        q.map((row) =>
          row.id === t.id ? { ...row, state: "cancelled" } : row,
        ),
      );
      return;
    }
    try {
      const accepted = await call<boolean>("transfer_control", {
        id: t.id,
        action,
      });
      if (!accepted) notify(tr("Transfer is finishing or has already ended."));
    } catch (e) {
      notify(errorText(e));
    }
  }
  async function runTransfer(t: Transfer) {
    if (
      !live.current ||
      cancelled.current.has(t.id) ||
      active.current.has(t.id)
    )
      return;
    active.current.add(t.id);
    skipped.current.delete(t.id);
    queueRef.current = queueRef.current.map(old => old.id === t.id ? { ...old, target: t.target } : old);
    setQueue((q) =>
      q.map((old) =>
        old.id === t.id ? { ...old, target: t.target, state: "running", error: undefined, skipped: undefined } : old,
      ),
    );
    try {
      const count = await call<number>("file_transfer", {
        id: t.id,
        source: t.source,
        dest: t.dest,
        overwrite: false,
        confirmOverwrite: true,
      });
      setQueue((q) =>
        q.map((old) =>
          old.id === t.id
            ? { ...old, state: count === 0 && (skipped.current.get(t.id) ?? 0) > 0 ? "skipped" : "done", skipped: skipped.current.get(t.id), bytes: count, total: count }
            : old,
        ),
      );
    } catch (e) {
      setQueue((q) =>
        q.map((old) =>
          old.id === t.id
            ? {
                ...old,
                state: errorText(e).includes("Transfer cancelled")
                  ? "cancelled"
                  : "error",
                error: errorText(e),
              }
            : old,
        ),
      );
    } finally {
      cancelConflicts(t.id);
      active.current.delete(t.id);
    }
  }
  async function transfer(i: number, entries?: FileEntry[]) {
    const source = paneRef.current[i],
      dest = paneRef.current[1 - i];
    if (!dest.endpoint.connection) {
      notify(tr("Connect the destination panel first."));
      return;
    }
    if (source.loading || source.error || dest.loading || dest.error) {
      notify(tr("Wait for both directories to load successfully."));
      return;
    }
    const selected =
      entries ?? source.entries.filter((e) => source.selected.includes(e.path));
    const transfers: Transfer[] = selected
      .filter(
        (e) =>
          !queueRef.current.some(
            (t) =>
              (active.current.has(t.id) || t.state === "queued") &&
              t.source.path === e.path &&
              t.source.connection === source.endpoint.connection &&
              t.dest.path === join(dest.endpoint, e.name),
          ),
      )
      .map((e) => ({
        id: crypto.randomUUID(),
        name: e.name,
        source: { ...source.endpoint, path: e.path },
        dest: { ...dest.endpoint, path: join(dest.endpoint, e.name) },
        target: { pane: 1 - i, epoch: epochs.current[1 - i] },
        state: "queued",
        bytes: 0,
        total: e.size,
      }));
    queueRef.current = [...queueRef.current, ...transfers];
    setQueue((q) => [...q, ...transfers]);
    for (const t of transfers) await runTransfer(t);
    if (
      paneRef.current[1 - i].endpoint.connection === dest.endpoint.connection &&
      paneRef.current[1 - i].endpoint.path === dest.endpoint.path
    )
      await load(1 - i);
  }
  function copyUnavailable(i: number) {
    const source = paneRef.current[i],
      dest = paneRef.current[1 - i];
    if (!dest.endpoint.connection)
      return tr("Connect the destination panel first.");
    if (source.loading || source.error || dest.loading || dest.error)
      return tr("Wait for both directories to load successfully.");
    return "";
  }
  async function uploadFiles(i: number) {
    const endpoint = { ...paneRef.current[i].endpoint };
    const epoch = epochs.current[i];
    setUploadPending(i);
    try {
      const paths = await open({ title: tr("Upload files…"), multiple: true, directory: false });
      if (!paths || !live.current) return;
      const current = paneRef.current[i];
      if (!visibleRef.current || epochs.current[i] !== epoch ||
          current.endpoint.connection !== endpoint.connection || current.endpoint.path !== endpoint.path) {
        notify(tr("The directory changed. Choose the file again."));
        return;
      }
      await dropRef.current(i, typeof paths === "string" ? [paths] : paths);
    } catch (e) {
      if (live.current) notify(errorText(e));
    } finally {
      if (live.current) setUploadPending(null);
    }
  }
  dropRef.current = async (i, paths) => {
    if (!live.current || !visibleRef.current) return;
    const pane = paneRef.current[i];
    const endpoint = { ...pane.endpoint };
    if (!endpoint.connection) {
      notify(tr("Connect the destination panel first."));
      return;
    }
    if (pane.loading || pane.error) {
      notify(tr("Wait for both directories to load successfully."));
      return;
    }
    const transfers: Transfer[] = [...new Set(paths)].filter(path => !queueRef.current.some(t =>
      (active.current.has(t.id) || t.state === "queued") &&
      t.source.connection === "local" && t.source.path === path &&
      t.dest.connection === endpoint.connection &&
      t.dest.path === join(endpoint, path.split(/[\\/]/).pop() || ""),
    )).map((path) => ({
      id: crypto.randomUUID(),
      name: path.split(/[\\/]/).pop() || path,
      source: { connection: "local", path },
      dest: {
        ...endpoint,
        path: join(endpoint, path.split(/[\\/]/).pop() || ""),
      },
      target: { pane: i, epoch: epochs.current[i] },
      state: "queued",
      bytes: 0,
      total: 0,
    }));
    if (!transfers.length) return;
    queueRef.current = [...queueRef.current, ...transfers];
    setQueue(q => [...q, ...transfers]);
    for (const t of transfers) await runTransfer(t);
    if (
      paneRef.current[i].endpoint.connection === endpoint.connection &&
      paneRef.current[i].endpoint.path === endpoint.path
    )
      await load(i);
  };
  async function doAction() {
    if (!action || actionBusy.current) return;
    if (
      ["mkdir", "rename"].includes(action.type) &&
      (!value.trim() || value === "." || value === ".." || /[\\/]/.test(value))
    ) {
      notify(tr("Enter a single file or folder name."));
      return;
    }
    if (action.type === "chmod" && !/^[0-7]{3,4}$/.test(value)) {
      notify(tr("Enter 3 or 4 octal permission digits."));
      return;
    }
    actionBusy.current = true;
    setActionPending(true);
    const pane = paneRef.current[action.pane];
    try {
      if (!pane.endpoint.connection || pane.loading || pane.error)
        throw Error(tr("Wait for both directories to load successfully."));
      if (
        action.endpoint &&
        (pane.endpoint.connection !== action.endpoint.connection ||
          pane.endpoint.path !== action.endpoint.path)
      )
        throw Error("The directory changed. Choose the file again.");
      if (action.type === "remove") {
        const failed: FileEntry[] = [],
          errors: string[] = [];
        for (const file of action.entries ?? [action.entry!]) {
          if (!live.current) return;
          try {
            await call("file_action", {
              endpoint: { ...pane.endpoint, path: file.path },
              action: "remove",
              target: null,
              permissions: null,
            });
          } catch (error) {
            failed.push(file);
            errors.push(`${file.name}: ${errorText(error)}`);
          }
        }
        if (!live.current) return;
        setAction(
          failed.length
            ? { ...action, entries: failed, entry: failed[0] }
            : null,
        );
        await load(action.pane);
        if (failed.length)
          notify(
            tr("{count} item(s) could not be deleted. {errors}", {
              count: failed.length,
              errors: errors.join("; "),
            }),
          );
        return;
      }
      const endpoint = {
        ...pane.endpoint,
        path:
          action.type === "mkdir"
            ? join(pane.endpoint, value)
            : action.entry!.path,
      };
      await call("file_action", {
        endpoint,
        action: action.type,
        target: action.type === "rename" ? join(pane.endpoint, value) : null,
        permissions: action.type === "chmod" ? parseInt(value, 8) : null,
      });
      if (!live.current) return;
      setAction(null);
      await load(action.pane);
    } catch (e) {
      notify(errorText(e));
    } finally {
      actionBusy.current = false;
      setActionPending(false);
    }
  }
  async function editFile(i: number, entry: FileEntry) {
    const target = { pane: i, epoch: epochs.current[i] };
    const remote = { ...paneRef.current[i].endpoint, path: entry.path };
    try {
      const edit = await call<{ id: string; path: string; name: string }>(
        "file_edit",
        { endpoint: { ...paneRef.current[i].endpoint, path: entry.path } },
      );
      if (live.current) setEdits((a) => [...a, { ...edit, target, remote }]);
    } catch (e) {
      notify(errorText(e));
    }
  }
  function fileMenu(
    e: React.MouseEvent<HTMLElement> | React.KeyboardEvent<HTMLElement>,
    i: number,
    entry?: FileEntry,
  ) {
    e.preventDefault();
    e.stopPropagation();
    const pane = paneRef.current[i];
    if (!pane.endpoint.connection || pane.loading || pane.error) return;
    const selected = entry
      ? pane.selected.includes(entry.path)
        ? pane.selected
        : [entry.path]
      : [];
    const entries = pane.entries.filter((file) => selected.includes(file.path));
    if (entry) patch(i, { selected });
    const actions: MenuAction[] = [];
    const begin = (type: string) => {
      setAction({
        pane: i,
        type,
        entry,
        entries,
        endpoint: { ...pane.endpoint },
      });
      setValue(
        type === "rename"
          ? entry!.name
          : type === "chmod"
            ? entry!.permissions
              ? (entry!.permissions & 0o7777).toString(8)
              : "644"
            : "",
      );
    };
    if (entry && entries.length === 1 && entry.directory)
      actions.push({
        id: "open",
        label: tr("Open folder"),
        icon: <Folder size={15} />,
        run: () => load(i, { ...pane.endpoint, path: entry.path }),
      });
    if (
      entry &&
      entries.length === 1 &&
      !entry.directory &&
      pane.endpoint.connection !== "local"
    )
      actions.push({
        id: "edit",
        label: tr("Open in external editor"),
        icon: <Pencil size={15} />,
        run: () => editFile(i, entry),
      });
    if (entry) {
      actions.push({
        id: "transfer",
        label: tr("Copy to target directory"),
        icon: i ? <ArrowLeft size={15} /> : <ArrowRight size={15} />,
        disabled:
          !paneRef.current[1 - i].endpoint.connection ||
          paneRef.current[1 - i].loading ||
          !!paneRef.current[1 - i].error,
        run: () => transfer(i, entries),
      });
      actions.push({
        id: "path",
        label: tr("Copy path"),
        icon: <Copy size={15} />,
        separator: true,
        run: () => copyText(entries.map((file) => file.path).join("\n")),
      });
      if (entries.length === 1) {
        actions.push({
          id: "rename",
          label: tr("Rename…"),
          icon: <Pencil size={15} />,
          run: () => begin("rename"),
        });
        if (pane.endpoint.connection !== "local")
          actions.push({
            id: "permissions",
            label: tr("Permissions…"),
            icon: <Info size={15} />,
            run: () => begin("chmod"),
          });
      }
      actions.push({
        id: "delete",
        label: tr("Delete…"),
        icon: <Trash2 size={15} />,
        danger: true,
        separator: true,
        run: () => begin("remove"),
      });
    } else {
      actions.push({
        id: "new",
        label: tr("New folder…"),
        icon: <FolderPlus size={15} />,
        run: () => begin("mkdir"),
      });
      actions.push({
        id: "all",
        label: tr("Select all"),
        run: () =>
          patch(i, {
            selected: pane.entries
              .filter((f) => hidden || !f.name.startsWith("."))
              .map((f) => f.path),
          }),
      });
    }
    actions.push({
      id: "refresh",
      label: tr("Refresh"),
      icon: <RefreshCw size={15} />,
      separator: true,
      run: () => load(i),
    });
    setContext({
      position: menuPosition(e),
      title:
        entries.length > 1
          ? tr("{count} files", { count: entries.length })
          : (entry?.name ?? tr("Directory")),
      actions,
    });
  }
  return (
    <div className="sftp-page" data-dragging={dragging || undefined}
      onPointerMove={(ev) => {
        const current = drag.current;
        if (
          current?.pointerId === ev.pointerId &&
          !current.moved &&
          Math.hypot(
            ev.clientX - current.x,
            ev.clientY - current.y,
          ) >= 5
        ) {
          ev.currentTarget.setPointerCapture(ev.pointerId);
          current.moved = true;
          setDragging(true);
        }
      }}
      onPointerUp={(ev) => {
        const current = drag.current;
        drag.current = null;
        setDragging(false);
        if (
          !current ||
          current.pointerId !== ev.pointerId ||
          !current.moved
        )
          return;
        suppressClick.current = true;
        const target = document
          .elementFromPoint(ev.clientX, ev.clientY)
          ?.closest<HTMLElement>("[data-file-pane]");
        const source = paneRef.current[current.pane];
        if (
          live.current &&
          visibleRef.current &&
          target &&
          Number(target.dataset.filePane) !== current.pane &&
          source.endpoint.connection ===
            current.endpoint.connection &&
          source.endpoint.path === current.endpoint.path
        )
          void transfer(
            current.pane,
            source.selected.includes(current.entry.path)
              ? undefined
              : [current.entry],
          );
      }}
      onPointerCancel={() => {
        drag.current = null;
        setDragging(false);
      }}
      onLostPointerCapture={() => {
        drag.current = null;
        setDragging(false);
      }}
    >
      {context && (
        <ContextMenu
          position={context.position}
          title={context.title}
          actions={context.actions}
          onClose={() => setContext(null)}
          onError={(e) => notify(errorText(e))}
        />
      )}
      <div className="page-heading">
        <div>
          <span className="eyebrow">{tr("FILE TRANSFER")}</span>
          <h1>SFTP</h1>
          <p>{tr("Two panels. Every file within reach.")}</p>
        </div>
        <div className="button-row">
          <Check checked={hidden} onChange={setHidden}>
            {tr("Hidden files")}
          </Check>
        </div>
      </div>
      {edits.map((edit) => (
        <div className="notice" key={edit.id}>
          <span>
            {tr("Editing")} {edit.name}{" "}
            {tr(
              "in your external editor. Save there, then upload. A temporary plain-text copy is kept while editing.",
            )}
          </span>
          <button
            className="secondary"
            disabled={editPending || !!editConflict}
            onClick={async () => {
              try {
                await call("file_edit_save", {
                  id: edit.id,
                  overwrite: false,
                  close: false,
                });
                notify(tr("Remote file updated."));
              } catch (e) {
                if (String(e).includes("Remote file changed since opening.")) {
                  if (targetValid(edit.target, edit.remote, edit.name)) setEditConflict(edit);
                  else notify(tr("The directory changed. Choose the file again."));
                } else notify(errorText(e));
              }
            }}
          >
            {tr("Upload saved changes")}
          </button>
          <button
            className="text-btn"
            onClick={async () => {
              await call("file_edit_save", {
                id: edit.id,
                overwrite: false,
                close: true,
              });
              setEdits((a) => a.filter((e) => e.id !== edit.id));
              setEditConflict(current => current?.id === edit.id ? null : current);
            }}
          >
            {tr("Finish editing")}
          </button>
        </div>
      ))}
      <div className="sftp-panels">
        {panes.map((p, i) => (
          <section className="file-pane" data-file-pane={i} key={i}>
            <header>
              {hosts[i] === "local" ? (
                <HardDrive size={17} />
              ) : (
                <Server size={17} />
              )}
              <SftpHostPicker
                label={i ? tr("Right connection") : tr("Left connection")}
                value={hosts[i]}
                records={records}
                recent={recentHosts}
                visible={visible}
                onSelect={(id) => void connect(i, id)}
              />
              <button
                className="icon-btn"
                title={tr("Refresh directory")}
                disabled={p.loading || !p.endpoint.connection}
                onClick={() => void load(i)}
              >
                <RefreshCw size={16} />
              </button>
            </header>
            <div className="path-bar">
              <button
                className="icon-btn"
                title={tr("Parent directory")}
                disabled={!p.endpoint.connection}
                onClick={() => {
                  const path =
                    p.endpoint.connection === "local" &&
                    (/^[A-Za-z]:[\\/]?$/.test(p.endpoint.path) ||
                      /^\\\\[^\\/]+[\\/][^\\/]+[\\/]?$/.test(p.endpoint.path))
                      ? p.endpoint.path
                      : p.endpoint.path
                          .replace(/[\\/]$/, "")
                          .split(/[\\/]/)
                          .slice(0, -1)
                          .join(
                            p.endpoint.connection === "local" &&
                              /^(?:[A-Za-z]:|\\\\)/.test(p.endpoint.path)
                              ? "\\"
                              : "/",
                          ) +
                        (p.endpoint.connection === "local" &&
                        /^[A-Za-z]:/.test(p.endpoint.path)
                          ? "\\"
                          : "");
                  void load(i, { ...p.endpoint, path: path || "/" });
                }}
              >
                <ArrowUp size={16} />
              </button>
              <input
                aria-label={i ? tr("Right path") : tr("Left path")}
                placeholder={tr("Directory path")}
                value={paths[i]}
                onChange={(e) =>
                  setPaths((a) =>
                    a.map((v, n) => (n === i ? e.target.value : v)),
                  )
                }
                onKeyDown={(e) => {
                  if (e.key === "Enter")
                    void load(
                      i,
                      { ...p.endpoint, path: paths[i] },
                      p.endpoint.connection === "local" ? paths[i] : undefined,
                    );
                }}
              />
              {p.endpoint.connection === "local" && (
                <button
                  className="icon-btn"
                  title={tr("Choose local directory")}
                  onClick={async () => {
                    const path = await open({
                      directory: true,
                      multiple: false,
                    });
                    if (typeof path === "string")
                      void load(i, { connection: "local", path });
                  }}
                >
                  <Folder size={16} />
                </button>
              )}
            </div>
            <div className="file-actions">
              {p.endpoint.connection && p.endpoint.connection !== "local" && (
                <button
                  className="text-btn"
                  disabled={p.loading || !!p.error || uploadPending !== null}
                  onClick={() => void uploadFiles(i)}
                >
                  <Upload size={15} />
                  {tr("Upload files…")}
                </button>
              )}
              <button
                className="text-btn"
                disabled={!p.endpoint.connection || p.loading || !!p.error}
                onClick={() => {
                  setAction({
                    pane: i,
                    type: "mkdir",
                    endpoint: { ...p.endpoint },
                  });
                  setValue("");
                }}
              >
                <FolderPlus size={15} />
                {tr("New folder")}
              </button>
              <button
                className="text-btn"
                disabled={!p.selected.length || !!copyUnavailable(i)}
                title={copyUnavailable(i) || undefined}
                onClick={() => void transfer(i)}
              >
                {i ? <ArrowLeft size={15} /> : <ArrowRight size={15} />}
                {tr(i ? "Copy to left panel" : "Copy to right panel")}
              </button>
              <span>
                {p.entries.length} {tr("items")}
              </span>
            </div>
            {copyUnavailable(i) && (
              <div className="file-transfer-hint">{copyUnavailable(i)}</div>
            )}
            <div className="file-columns">
              <span>{tr("Name")}</span>
              <span>{tr("Size")}</span>
              <span>{tr("Modified")}</span>
            </div>
            <div className="file-list" onContextMenu={(e) => fileMenu(e, i)}>
              {p.loading ? (
                <div className="file-empty">
                  <Busy label={tr("Loading files…")} />
                </div>
              ) : p.error ? (
                <div className="notice error">{p.error}</div>
              ) : !p.endpoint.connection ? (
                <div className="file-empty">
                  <Server size={35} />
                  <h3>{tr("Connect to a server")}</h3>
                  <p>{tr("Choose an SSH host above to browse its files.")}</p>
                </div>
              ) : (
                p.entries
                  .filter((e) => hidden || !e.name.startsWith("."))
                  .map((e) => (
                    <div
                      key={e.path}
                      tabIndex={0}
                      role="button"
                      aria-label={e.name}
                      aria-pressed={p.selected.includes(e.path)}
                      onContextMenu={(ev) => fileMenu(ev, i, e)}
                      onKeyDown={(ev) => {
                        if (
                          ev.key === "ContextMenu" ||
                          (ev.key === "F10" && ev.shiftKey)
                        )
                          fileMenu(ev, i, e);
                        else if (ev.key === "Enter" || ev.key === " ") {
                          ev.preventDefault();
                          patch(i, { selected: [e.path] });
                        }
                      }}
                      className={
                        "file-row " +
                        (p.selected.includes(e.path) ? "selected" : "")
                      }
                      onPointerDown={(ev) => {
                        if (ev.button !== 0 || !ev.isPrimary || ev.pointerType === "touch") return;
                        suppressClick.current = false;
                        drag.current = {
                          pointerId: ev.pointerId,
                          pane: i,
                          entry: e,
                          endpoint: { ...p.endpoint },
                          x: ev.clientX,
                          y: ev.clientY,
                          moved: false,
                        };
                      }}
                      onClick={(ev) => {
                        if (suppressClick.current) {
                          suppressClick.current = false;
                          return;
                        }
                        patch(i, {
                          selected:
                            ev.ctrlKey || ev.metaKey
                              ? p.selected.includes(e.path)
                                ? p.selected.filter((x) => x !== e.path)
                                : [...p.selected, e.path]
                              : [e.path],
                        });
                      }}
                      onDoubleClick={() => {
                        if (e.directory)
                          void load(i, { ...p.endpoint, path: e.path });
                      }}
                    >
                      <div className="file-name">
                        {e.directory ? (
                          <Folder size={17} className="folder-icon" />
                        ) : (
                          <File size={16} />
                        )}
                        <span title={e.name}>{e.name}</span>
                      </div>
                      <span>{e.directory ? "—" : bytes(e.size)}</span>
                      <span>
                        {e.modified
                          ? new Date(e.modified * 1000).toLocaleDateString()
                          : "—"}
                      </span>
                    </div>
                  ))
              )}
            </div>
            <footer>
              <span>
                {p.selected.length
                  ? tr("{count} selected", { count: p.selected.length })
                  : tr("Ready")}
              </span>
              {p.selected.length === 1 &&
                (() => {
                  const file = p.entries.find((f) => f.path === p.selected[0]);
                  return (
                    file && (
                      <span className="file-properties" title={file.path}>
                        {file.name} ·{" "}
                        {file.directory ? tr("Folder") : bytes(file.size)}
                        {file.permissions != null
                          ? " · " + (file.permissions & 0o7777).toString(8)
                          : ""}
                      </span>
                    )
                  );
                })()}
            </footer>
          </section>
        ))}
      </div>
      <section className="transfer-queue">
        <header>
          <ArrowDownToLine size={16} />
          <h3>{tr("Transfer queue")}</h3>
          <span>
            {queue.filter((t) => t.state === "done").length} completed
          </span>
          <button
            className="text-btn"
            onClick={() => setQueue((q) => q.filter((t) => !["done", "skipped"].includes(t.state)))}
          >
            {tr("Clear completed")}
          </button>
        </header>
        {!queue.length ? (
          <div className="queue-empty">
            {tr(
              "Drag files between panels or right-click and choose Copy to target directory.",
            )}
          </div>
        ) : (
          queue.map((t) => (
            <div className="transfer-row" key={t.id}>
              {t.state === "done" ? (
                <CheckCircle2 size={17} className="success-text" />
              ) : (
                <File size={17} />
              )}
              <div>
                <strong>{t.name}</strong>
                <small title={t.error ?? t.dest.path}>
                  {t.error ?? t.dest.path}
                </small>
              </div>
              <span>
                {bytes(t.bytes)} / {bytes(t.total)}
              </span>
              <div className="progress-track">
                <i
                  style={{
                    width: `${t.total ? Math.min(100, (t.bytes / t.total) * 100) : 0}%`,
                  }}
                />
              </div>
              <span className={t.state === "error" ? "danger" : "muted"}>
                {tr(t.state[0].toUpperCase() + t.state.slice(1))}
                {!!t.skipped && t.state !== "skipped" && ` · ${tr("{count} skipped", { count: t.skipped })}`}
              </span>
              {["queued", "running", "paused"].includes(t.state) && (
                <div className="button-row">
                  {t.state !== "queued" && (
                    <button
                      className="text-btn"
                      onClick={() =>
                        void control(
                          t,
                          t.state === "paused" ? "resume" : "pause",
                        )
                      }
                    >
                      {t.state === "paused" ? tr("Resume") : tr("Pause")}
                    </button>
                  )}
                  <button
                    className="icon-btn"
                    title={tr("Cancel transfer")}
                    onClick={() => void control(t, "cancel")}
                  >
                    <X size={16} />
                  </button>
                </div>
              )}
              {(t.state === "error" || t.state === "cancelled") && (
                <button
                  className="icon-btn"
                  title={tr("Retry transfer")}
                  onClick={() => {
                    cancelled.current.delete(t.id);
                    const pane = paneRef.current[t.target.pane];
                    if (pane.endpoint.connection !== t.dest.connection || join(pane.endpoint, t.name) !== t.dest.path) {
                      notify(tr("The directory changed. Choose the file again."));
                      return;
                    }
                    void runTransfer({ ...t, target: { ...t.target, epoch: epochs.current[t.target.pane] } });
                  }}
                >
                  <RotateCcw size={16} />
                </button>
              )}
            </div>
          ))
        )}
      </section>
      {conflicts[0] ? (
        <Modal title={tr("Replace existing file?")} onClose={() => void answerConflict(conflicts[0], "cancel")}>
          <div className="modal-body">
            <p>{tr("A file already exists at the destination. Replace only this file?")}</p>
            <p style={{ overflowWrap: "anywhere" }}>{conflicts[0].dest.path}</p>
          </div>
          <footer>
            <button className="secondary" onClick={() => void answerConflict(conflicts[0], "cancel")}>{tr("Cancel transfer")}</button>
            <button className="secondary" onClick={() => void answerConflict(conflicts[0], "skip")}>{tr("Skip file")}</button>
            <button className="primary" onClick={() => void answerConflict(conflicts[0], "replace")}>{tr("Replace file")}</button>
          </footer>
        </Modal>
      ) : editConflict && (
        <Modal title={tr("Replace existing file?")} onClose={() => setEditConflict(null)}>
          <div className="modal-body">
            <p>{tr("The remote file changed since opening. Replace it with your saved changes?")}</p>
            <p style={{ overflowWrap: "anywhere" }}>{editConflict.remote.path}</p>
          </div>
          <footer>
            <button className="secondary" disabled={editPending} onClick={() => setEditConflict(null)}>{tr("Cancel")}</button>
            <button className="primary" disabled={editPending} onClick={async () => {
              const edit = editConflict;
              if (editPending || !targetValid(edit.target, edit.remote, edit.name)) { setEditConflict(null); return; }
              setEditPending(true);
              setEditConflict(null);
              try {
                await call("file_edit_save", { id: edit.id, overwrite: true, close: false });
                notify(tr("Remote file updated."));
              } catch (e) { if (live.current) notify(errorText(e)); }
              finally { if (live.current) setEditPending(false); }
            }}>{tr("Replace file")}</button>
          </footer>
        </Modal>
      )}
      {action && (
        <Modal
          title={
            {
              mkdir: tr("New folder"),
              rename: tr("Rename"),
              chmod: tr("Change permissions"),
              remove: tr("Delete files"),
            }[action.type]!
          }
          onClose={() => {
            if (!actionBusy.current) setAction(null);
          }}
        >
          <div className="modal-body">
            {action.type === "remove" ? (
              <p>
                {tr("Delete")}{" "}
                <strong>
                  {(action.entries?.length ?? 0) > 1
                    ? tr("{count} selected items", {
                        count: action.entries!.length,
                      })
                    : action.entry?.name}
                </strong>
                {tr("? Directories must be empty.")}
              </p>
            ) : (
              <Field
                label={
                  action.type === "chmod"
                    ? tr("Permissions (octal)")
                    : tr("Name")
                }
                value={value}
                onChange={setValue}
              />
            )}
          </div>
          <footer>
            <button
              className="secondary"
              disabled={actionPending}
              onClick={() => setAction(null)}
            >
              {tr("Cancel")}
            </button>
            <button
              className={action.type === "remove" ? "danger-button" : "primary"}
              disabled={actionPending}
              onClick={() => void doAction()}
            >
              {action.type === "remove" ? tr("Delete") : tr("Apply")}
            </button>
          </footer>
        </Modal>
      )}
    </div>
  );
}
export default memo(Sftp);
