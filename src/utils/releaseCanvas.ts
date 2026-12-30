/** Android WebView keeps a canvas backing store until GC; shrinking it frees the memory now. */
export function releaseCanvas(canvas: HTMLCanvasElement | null | undefined): void {
  if (!canvas) return;
  canvas.width = 0;
  canvas.height = 0;
}
