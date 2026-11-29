import type { ChildrenById, FileTreeNode } from '@ply/ui/react/components';
import type { RenderableFileNode } from '@core/features/editor/api/browser/file-tree/tree-utils';

// The store reuses nodes and child lists for unchanged entries; mapping them through
// these caches keeps that identity, so the tree only re-sorts folders that changed.
const fileTreeNodeCache = new WeakMap<RenderableFileNode, FileTreeNode>();
const fileTreeListCache = new WeakMap<readonly RenderableFileNode[], readonly FileTreeNode[]>();

export function mapFileTreeData(
  roots: readonly RenderableFileNode[],
  children: Map<string | null, RenderableFileNode[]>
): { rootNodes: readonly FileTreeNode[]; childrenById: ChildrenById } {
  const mappedChildren = new Map<string | null, readonly FileTreeNode[]>();
  for (const [parentId, entries] of children) {
    mappedChildren.set(parentId, toFileTreeNodes(entries));
  }
  return {
    rootNodes: toFileTreeNodes(roots),
    childrenById: mappedChildren,
  };
}

function toFileTreeNodes(nodes: readonly RenderableFileNode[]): readonly FileTreeNode[] {
  let mapped = fileTreeListCache.get(nodes);
  if (!mapped) {
    mapped = nodes.map((node) => {
      let treeNode = fileTreeNodeCache.get(node);
      if (!treeNode) {
        treeNode = toFileTreeNode(node);
        fileTreeNodeCache.set(node, treeNode);
      }
      return treeNode;
    });
    fileTreeListCache.set(nodes, mapped);
  }
  return mapped;
}

function toFileTreeNode(node: RenderableFileNode): FileTreeNode {
  return {
    id: node.id,
    path: node.path,
    name: node.name,
    parentId: node.parentId,
    parentPath: node.parentPath,
    depth: node.depth,
    type: node.type,
    symlink: Boolean(node.symlink),
    symlinkTargetKind: node.symlink?.targetType,
    isHidden: node.isHidden,
    extension: node.extension,
  };
}
