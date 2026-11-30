type FlowNode = { id: string; dependencies: readonly string[] };

export const flowNodeWidth = 96;
export const flowNodeHeight = 40;
export const flowNodeFocusInset = 5;
const columnGap = 12;
const rowGap = 8;
// The selected frame extends 2px on each side. Keep the arrowhead outside it.
const edgeInset = 3;
const padding = flowNodeFocusInset;
const trackGap = 7;

export function layoutFlowDiagram<T extends FlowNode>(lanes: readonly (readonly T[])[]) {
  const rowCount = Math.max(1, ...lanes.map((lane) => lane.length));
  const columns = new Map(lanes.flatMap((lane, column) => lane.map(({ id }) => [id, column])));
  const steps = lanes.flat();
  const upstream = new Map(
    steps.map(({ id, dependencies }) => {
      const column = columns.get(id)!;
      return [id, dependencies.filter((source) => (columns.get(source) ?? Infinity) < column)];
    })
  );

  const graphEdges = steps.flatMap((target) => {
    // A direct shortcut does not add ordering information when another incoming path
    // already reaches that prerequisite. Start with the closest dependencies so each
    // ancestor is visited at most once per target.
    const covered = new Set<string>();
    return upstream
      .get(target.id)!
      .sort((a, b) => columns.get(b)! - columns.get(a)!)
      .flatMap((source) => {
        if (covered.has(source)) return [];
        const remaining = [source];
        for (let index = 0; index < remaining.length; index++) {
          const id = remaining[index];
          if (covered.has(id)) continue;
          covered.add(id);
          remaining.push(...upstream.get(id)!);
        }
        return [
          {
            source,
            target: target.id,
            from: columns.get(source)!,
            to: columns.get(target.id)!,
          },
        ];
      });
  });

  // Non-adjacent dependencies go above the nodes instead of through unrelated columns.
  // Tracks can be shared only when their horizontal spans do not overlap.
  const tracks: number[] = [];
  const routedEdges = graphEdges
    .sort((a, b) => a.from - b.from)
    .map((edge) => {
      if (edge.to === edge.from + 1) return { ...edge, track: undefined };
      const reusableTrack = tracks.findIndex((end) => end <= edge.from);
      const track = reusableTrack === -1 ? tracks.length : reusableTrack;
      tracks[track] = edge.to;
      return { ...edge, track };
    });
  const gutter = tracks.length * trackGap;
  const nodes = lanes.flatMap((lane, column) =>
    lane.map((node, row) => ({
      node,
      x: padding + column * (flowNodeWidth + columnGap),
      y: padding + gutter + (row + (rowCount - lane.length) / 2) * (flowNodeHeight + rowGap),
    }))
  );
  const positions = new Map(nodes.map((position) => [position.node.id, position]));
  const edges = routedEdges.map(({ source, target, track }) => {
    const start = positions.get(source)!;
    const end = positions.get(target)!;
    const x1 = start.x + flowNodeWidth + edgeInset;
    const x2 = end.x - edgeInset;
    const y1 = start.y + flowNodeHeight / 2;
    const y2 = end.y + flowNodeHeight / 2;
    const middle = (x1 + x2) / 2;
    const top = track === undefined ? undefined : padding + track * trackGap;
    const path =
      top === undefined
        ? `M ${x1} ${y1} C ${middle} ${y1}, ${middle} ${y2}, ${x2} ${y2}`
        : `M ${x1} ${y1} H ${x1 + 3} V ${top} H ${x2 - 5} V ${y2} H ${x2}`;
    return { source, target, path };
  });

  return {
    width: 2 * padding + lanes.length * flowNodeWidth + Math.max(0, lanes.length - 1) * columnGap,
    height: 2 * padding + gutter + rowCount * flowNodeHeight + (rowCount - 1) * rowGap,
    nodes,
    edges,
  };
}
