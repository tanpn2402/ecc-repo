// Chat -> editor: "open this file at these lines". The editor pane is a lazy
// chunk that may not be mounted yet, so a request made before it subscribes
// is kept and delivered on subscribe.

export interface OpenRequest {
  path: string;
  line?: number;
  endLine?: number;
  /** Reveal the first occurrence of this text (an Edit tool's new_string). */
  find?: string;
  /** Open as a diff against HEAD (from the Changes list); false = the plain editor. */
  diff?: boolean;
}

type Listener = (req: OpenRequest) => void;

const listeners = new Set<Listener>();
let pending: OpenRequest | null = null;

export const editorBus = {
  open(req: OpenRequest) {
    if (listeners.size) listeners.forEach((l) => l(req));
    else pending = req;
  },
  subscribe(l: Listener): () => void {
    listeners.add(l);
    if (pending) {
      const p = pending;
      pending = null;
      l(p);
    }
    return () => {
      listeners.delete(l);
    };
  },
};
