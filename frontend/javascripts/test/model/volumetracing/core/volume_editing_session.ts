import type { AffineMap } from "viewer/model/volumetracing/core/affine_map";
import type { TransactionDiff, TransactionId } from "viewer/model/volumetracing/core/bucket_diff";
import { resolve } from "viewer/model/volumetracing/core/flood_fill_resolver";
import type {
  BucketAddress,
  EditContext,
  MagList,
  Vector3,
} from "viewer/model/volumetracing/core/volume_annotation_types";
import type {
  DataDependentShape,
  MaskShape,
} from "viewer/model/volumetracing/core/volume_edit_intents";
import type { VolumeJournal } from "viewer/model/volumetracing/core/volume_journal";
import { VolumeTransaction } from "viewer/model/volumetracing/core/volume_transaction";
import { rasterize } from "viewer/model/volumetracing/core/voxel_rasterizer";
import type { WorkingDataCube } from "./working_data_cube";

/**
 * Drives one editing session in the test harness (see volume_test_harness.ts):
 * opens transactions, routes intents to the rasterizer or the resolver, commits,
 * and records the resulting diffs. The app does this in the sagas instead.
 *
 * Deliberately framework-free — no store, no sagas, no React. A caller feeds it
 * pointer events; it emits TransactionDiffs.
 */
export class VolumeEditingSession {
  private sequence = 0;
  private transactionCounter = 0;
  private markerCounter = 0;
  private stroke: {
    tx: VolumeTransaction;
    ctx: EditContext;
    path: Vector3[];
    radius: Vector3;
    planeAxis: 0 | 1 | 2 | null;
    voxelToShapeSpace?: AffineMap;
  } | null = null;

  /** Every committed transaction, in order. Stands in for the save queue. */
  readonly emitted: TransactionDiff[] = [];
  /** Undo stack of transaction ids, most recent last. */
  private readonly undoStack: TransactionId[] = [];
  private readonly redoStack: TransactionId[] = [];

  constructor(
    private readonly cube: WorkingDataCube,
    private readonly journal: VolumeJournal,
    private readonly mags: MagList,
  ) {}

  private nextTransaction(ctx: EditContext): VolumeTransaction {
    this.transactionCounter++;
    return new VolumeTransaction(`tx-${this.transactionCounter}`, ctx, this.cube, this.mags);
  }

  private finish(tx: VolumeTransaction, toolName: string): TransactionDiff {
    this.sequence++;
    const diff = tx.commit(this.sequence, toolName);
    this.journal.commitOpenWrites(diff.id, diff.bucketDiffs);
    this.emitted.push(diff);
    this.undoStack.push(diff.id);
    this.redoStack.length = 0;
    return diff;
  }

  // ── Brush ────────────────────────────────────────────────────────────────

  /** Pointer-down. Freezes the EditContext for the whole stroke. */
  beginBrushStroke(
    ctx: EditContext,
    start: Vector3,
    /** Per-axis radius in source-mag voxels (§ volume_edit_intents.ts). */
    radius: Vector3,
    planeAxis: 0 | 1 | 2 | null = 2,
    /** See the brush shape in volume_edit_intents.ts. */
    voxelToShapeSpace?: AffineMap,
  ): void {
    if (this.stroke != null) throw new Error("A brush stroke is already open");
    const tx = this.nextTransaction(ctx);
    // A pointer-down alone already paints a dab. The stroke is only opened once the dab
    // was rasterized, so that a throwing dab (e.g., for a singular map) leaves no stroke open.
    rasterize({ kind: "brush", path: [start], radius, planeAxis, voxelToShapeSpace }, ctx, tx);
    this.stroke = { tx, ctx, path: [start], radius, planeAxis, voxelToShapeSpace };
    tx.flushToCube();
  }

  /**
   * Pointer-move. Only the incremental capsule is rasterized; the transaction's
   * write set coalesces overlapping samples for free.
   */
  extendBrushStroke(point: Vector3): void {
    const stroke = this.stroke;
    if (stroke == null) throw new Error("No brush stroke is open");
    const previous = stroke.path[stroke.path.length - 1];
    stroke.path.push(point);
    rasterize(
      {
        kind: "brush",
        path: [previous, point],
        radius: stroke.radius,
        planeAxis: stroke.planeAxis,
        voxelToShapeSpace: stroke.voxelToShapeSpace,
      },
      stroke.ctx,
      stroke.tx,
    );
    stroke.tx.flushToCube();
  }

  /** Pointer-up. Runs mag propagation once and commits. */
  endBrushStroke(): TransactionDiff {
    const stroke = this.stroke;
    if (stroke == null) throw new Error("No brush stroke is open");
    this.stroke = null;
    return this.finish(stroke.tx, "brush");
  }

  // ── Data-dependent tools ─────────────────────────────────────────────────

  /**
   * Resolves first — possibly over many fetches — and only then opens a
   * transaction, so a transaction never spans an await.
   */
  async floodFill(
    shape: DataDependentShape,
    ctx: EditContext,
    signal?: AbortSignal,
  ): Promise<TransactionDiff> {
    const bucketWrites = await resolve(shape, ctx, this.cube, signal);
    const tx = this.nextTransaction(ctx);
    tx.recordAll(bucketWrites);
    tx.flushToCube();
    return this.finish(tx, "floodFill");
  }

  /** ML / quick-select style tools hand over a dense patch directly. */
  applyMask(shape: MaskShape, ctx: EditContext): TransactionDiff {
    const tx = this.nextTransaction(ctx);
    rasterize(shape, ctx, tx);
    tx.flushToCube();
    return this.finish(tx, "mask");
  }

  // ── Undo / redo ──────────────────────────────────────────────────────────

  // Undoes (skipped) or redoes the transaction with a marker, as the undo saga does, and refolds
  // the buckets it touched. Nothing is saved here, so the markers stay unsaved.
  private setSkipped(id: TransactionId, skipped: boolean): void {
    const edit = this.journal.editForTransaction(id);
    if (edit == null) return;
    this.markerCounter++;
    const addresses = this.journal.addUnsavedMarker(
      [edit],
      skipped,
      `marker-${this.markerCounter}`,
    );
    for (const address of addresses) {
      // The journal also accepts addresses without additional coordinates, which mean none.
      const fullAddress: BucketAddress = address.length === 5 ? address : [...address, null];
      this.cube.refoldFromJournal(fullAddress);
    }
  }

  /** Undo the most recent transaction (Ctrl+Z). */
  undo(): TransactionId | null {
    const id = this.undoStack.pop();
    if (id == null) return null;
    this.setSkipped(id, true);
    this.redoStack.push(id);
    return id;
  }

  redo(): TransactionId | null {
    const id = this.redoStack.pop();
    if (id == null) return null;
    this.setSkipped(id, false);
    this.undoStack.push(id);
    return id;
  }

  /**
   * Undo one specific transaction, leaving later ones in place — the history
   * panel case. Everything after it is replayed normally, which is the whole
   * point of folding forward rather than inverting.
   */
  undoById(id: TransactionId): void {
    this.setSkipped(id, true);
    const index = this.undoStack.indexOf(id);
    if (index >= 0) this.undoStack.splice(index, 1);
    this.redoStack.push(id);
  }

  redoById(id: TransactionId): void {
    this.setSkipped(id, false);
    const index = this.redoStack.indexOf(id);
    if (index >= 0) this.redoStack.splice(index, 1);
    this.undoStack.push(id);
  }
}
