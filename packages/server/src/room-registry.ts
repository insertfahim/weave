import { Room, type RoomDeps } from './room.js';

/** Loads rooms on first use and unloads them (after a final snapshot) when empty. */
export class RoomRegistry {
  private readonly rooms = new Map<string, Room>();

  constructor(private readonly deps: RoomDeps) {}

  get size(): number {
    return this.rooms.size;
  }

  acquire(name: string): Room {
    let room = this.rooms.get(name);
    if (!room) {
      room = Room.load(name, this.deps);
      this.rooms.set(name, room);
      this.deps.metrics.set('weave_rooms', this.rooms.size);
    }
    return room;
  }

  /** Call after a member leaves; unloads the room once nobody is left. */
  release(room: Room): void {
    if (room.size > 0 || this.rooms.get(room.name) !== room) return;
    room.flush();
    this.rooms.delete(room.name);
    this.deps.metrics.set('weave_rooms', this.rooms.size);
  }

  flushAll(): void {
    for (const room of this.rooms.values()) room.flush();
  }
}
