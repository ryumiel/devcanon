import type { Binding } from "../shared/settings.ts";
import {
  sessionState,
  type SessionObservation,
  type SessionState,
} from "../shared/session-observation.ts";

type Read = (
  binding: Binding,
  selectedHost: string,
  online: boolean,
) => Promise<SessionObservation | null>;
type Entry = {
  binding: Binding;
  readable: boolean;
  queued: boolean;
  state: SessionState;
};

// Eligibility can change while a ledger refresh is in flight. Keep a separate
// ticket per origin so another session becoming readable cannot consume a
// permission transition or cancel an independent read.
export class ProjectSessionReads {
  private hostId?: string;
  private refresh?: number;
  private entries = new Map<string, Entry>();
  private running = 0;
  private readonly read: Read;
  private readonly publish: (states: Map<string, SessionState>) => void;

  constructor(
    read: Read,
    publish: (states: Map<string, SessionState>) => void,
  ) {
    this.read = read;
    this.publish = publish;
  }

  update(
    hostId: string,
    refresh: number,
    agents: string[],
    readable: string[],
  ) {
    const previous = this.entries;
    const sameHost = hostId === this.hostId;
    const sameRefresh = sameHost && refresh === this.refresh;
    const eligible = new Set(readable);
    this.hostId = hostId;
    this.refresh = refresh;
    this.entries = new Map();
    for (const id of agents) {
      const prior = sameHost ? previous.get(id) : undefined;
      const canRead = eligible.has(id);
      this.entries.set(
        id,
        sameRefresh && prior?.readable === canRead
          ? prior
          : {
              binding: { serverId: hostId, agentId: id },
              readable: canRead,
              queued: canRead,
              state: {
                state: canRead ? "loading" : "unavailable",
                last: prior?.state.last ?? null,
                resolved: false,
              },
            },
      );
    }
    this.notify();
    this.drain();
  }

  clear() {
    this.hostId = undefined;
    this.entries.clear();
  }

  private notify() {
    this.publish(
      new Map(Array.from(this.entries, ([id, entry]) => [id, entry.state])),
    );
  }

  private drain() {
    for (const entry of this.entries.values()) {
      if (this.running >= 4) break;
      if (!entry.queued) continue;
      entry.queued = false;
      this.running++;
      void this.observe(entry);
    }
  }

  private async observe(entry: Entry) {
    let result: SessionObservation | null = null;
    try {
      result = await this.read(entry.binding, entry.binding.serverId, true);
    } catch {
      // Failed reads retain dated history.
    }
    this.running--;
    if (this.entries.get(entry.binding.agentId) === entry) {
      entry.state = sessionState(entry.state, result);
      this.notify();
    }
    this.drain();
  }
}
