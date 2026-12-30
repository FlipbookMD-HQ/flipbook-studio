/** Texts are a few kilobytes, so steps are kept whole. */
const MOST_STEPS = 200;

/** Steps that can be undone. A step is what was there before it. */
export class History<Step> {
  #undo: Step[] = [];
  #redo: Step[] = [];
  /** The drag that made the last step, so its next change belongs to it. */
  #drag: string | null = null;

  get canUndo() {
    return this.#undo.length > 0;
  }
  get canRedo() {
    return this.#redo.length > 0;
  }

  /** Call it for every change. All changes with the same `drag` are one step. */
  add(before: Step, drag: string | null) {
    if (drag === null || drag !== this.#drag) {
      this.#undo.push(before);
      if (this.#undo.length > MOST_STEPS) this.#undo.shift();
    }
    this.#drag = drag;
    this.#redo = [];
  }

  /** US-68: more was changed in the last step. */
  extend(change: (step: Step) => Step) {
    const step = this.#undo.pop();
    if (step !== undefined) this.#undo.push(change(step));
    this.#drag = null;
  }

  /** `swap` puts a step in place, and returns what was there. */
  undo(swap: (step: Step) => Step) {
    this.#move(this.#undo, this.#redo, swap);
  }
  redo(swap: (step: Step) => Step) {
    this.#move(this.#redo, this.#undo, swap);
  }
  #move(from: Step[], to: Step[], swap: (step: Step) => Step) {
    const step = from.pop();
    if (step === undefined) return;
    this.#drag = null;
    to.push(swap(step));
  }
}
