import { CrdtError } from './errors.js';
import type { Id } from './types.js';

/**
 * One element of the sequence. `deleted` and `block` are the only fields that
 * change after creation; mutating them in place keeps edits cheap.
 */
export interface Item {
  readonly id: Id;
  readonly lamport: number;
  readonly origin: Id | null;
  readonly content: string;
  deleted: boolean;
  block: Block;
}

interface Block {
  items: Item[];
  visible: number;
}

/** Position between items: before `blocks[block].items[offset]`. */
export interface Cursor {
  readonly block: number;
  readonly offset: number;
}

const MAX_BLOCK = 512;

/**
 * Document-order list of items (tombstones included) stored as a list of
 * blocks, each caching its visible-character count. Index lookups skip whole
 * blocks, so the common operations cost O(n / B + B) instead of O(n).
 */
export class ItemList {
  private blocks: Block[] = [{ items: [], visible: 0 }];
  private visibleTotal = 0;
  private total = 0;

  get visibleLength(): number {
    return this.visibleTotal;
  }

  get size(): number {
    return this.total;
  }

  *[Symbol.iterator](): IterableIterator<Item> {
    for (const block of this.blocks) yield* block.items;
  }

  start(): Cursor {
    return { block: 0, offset: 0 };
  }

  /** Cursor pointing just after `item`. */
  after(item: Item): Cursor {
    const block = this.blocks.indexOf(item.block);
    return { block, offset: item.block.items.indexOf(item) + 1 };
  }

  /** The item right after `cursor`, or undefined at the end of the document. */
  itemAt(cursor: Cursor): Item | undefined {
    const block = this.blocks[cursor.block] as Block;
    if (cursor.offset < block.items.length) return block.items[cursor.offset];
    const next = this.blocks[cursor.block + 1];
    return next?.items[0];
  }

  next(cursor: Cursor): Cursor {
    const block = this.blocks[cursor.block] as Block;
    if (cursor.offset < block.items.length)
      return { block: cursor.block, offset: cursor.offset + 1 };
    return { block: cursor.block + 1, offset: 1 };
  }

  /** Inserts `item` at `cursor`, returning it with its block assigned. */
  insert(cursor: Cursor, item: Omit<Item, 'block'>): Item {
    const block = this.blocks[cursor.block] as Block;
    const placed = item as Item;
    placed.block = block;
    block.items.splice(cursor.offset, 0, placed);
    this.total++;
    if (!placed.deleted) {
      block.visible++;
      this.visibleTotal++;
    }
    if (block.items.length > MAX_BLOCK) this.split(cursor.block);
    return placed;
  }

  /** Number of visible items before `item`. */
  visibleIndexOf(item: Item): number {
    let count = 0;
    for (const block of this.blocks) {
      if (block === item.block) break;
      count += block.visible;
    }
    for (const other of item.block.items) {
      if (other === item) return count;
      if (!other.deleted) count++;
    }
    throw new CrdtError(`item ${item.id.client}:${item.id.seq} not in list`);
  }

  markDeleted(item: Item): void {
    if (item.deleted) return;
    item.deleted = true;
    item.block.visible--;
    this.visibleTotal--;
  }

  /** The visible item at visible `index`. */
  visibleAt(index: number): Item {
    const [found] = this.visibleRange(index, 1);
    if (!found) throw new CrdtError(`index ${index} out of range`);
    return found;
  }

  /** Visible items in [index, index + length). */
  visibleRange(index: number, length: number): Item[] {
    const result: Item[] = [];
    let skipped = 0;
    for (const block of this.blocks) {
      if (result.length === 0 && skipped + block.visible <= index) {
        skipped += block.visible;
        continue;
      }
      for (const item of block.items) {
        if (item.deleted) continue;
        if (skipped < index) skipped++;
        else result.push(item);
        if (result.length === length) return result;
      }
    }
    return result;
  }

  private split(index: number): void {
    const block = this.blocks[index] as Block;
    const half = block.items.length >> 1;
    const moved = block.items.splice(half);
    const sibling: Block = { items: moved, visible: 0 };
    for (const item of moved) {
      item.block = sibling;
      if (!item.deleted) sibling.visible++;
    }
    block.visible -= sibling.visible;
    this.blocks.splice(index + 1, 0, sibling);
  }
}
