import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  defaultKeyboardCoordinateGetter,
  useDraggable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type KeyboardCodes,
  type KeyboardSensorProps,
  type SensorInstance,
} from '@dnd-kit/core';
import { Grip, MoveDiagonal2, X } from 'lucide-react';
import {
  homepageColumns,
  type HomepageDevice,
  type TileAppearance,
  type TileStyle,
  type WorkspaceLayoutProfile,
  type WorkspaceWidgetItem,
} from '@luypage/contracts';
import { placeWorkspaceWidget } from '@luypage/domain';
import { tileStyleVariables } from './tile-appearance';

const ROW = 56;
const GAP = 16;

const DEFAULT_KEYBOARD_CODES: KeyboardCodes = {
  start: ['Space', 'Enter'],
  cancel: ['Escape'],
  end: ['Space', 'Enter'],
};

class ImmediateKeyboardSensor implements SensorInstance {
  static activators = KeyboardSensor.activators;
  autoScrollEnabled = false;
  private referenceCoordinates: { x: number; y: number } | null = null;
  private readonly doc: Document;
  private readonly win: Window;

  constructor(private readonly props: KeyboardSensorProps) {
    this.doc = (props.event.target instanceof Node ? props.event.target.ownerDocument : null) ?? document;
    this.win = this.doc.defaultView ?? window;
    props.activeNode.node.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    props.onStart({ x: 0, y: 0 });
    this.win.addEventListener('resize', this.handleCancel);
    this.win.addEventListener('visibilitychange', this.handleCancel);
    this.doc.addEventListener('keydown', this.handleKeyDown);
  }

  private handleKeyDown = (event: Event) => {
    if (event === this.props.event || !(event instanceof KeyboardEvent)) return;
    const { active, context, options } = this.props;
    const codes = options.keyboardCodes ?? DEFAULT_KEYBOARD_CODES;

    if (codes.end.includes(event.code)) {
      event.preventDefault();
      this.detach();
      this.props.onEnd();
      return;
    }

    if (codes.cancel.includes(event.code)) {
      event.preventDefault();
      this.detach();
      this.props.onCancel();
      return;
    }

    const { collisionRect } = context.current;
    const currentCoordinates = collisionRect ? { x: collisionRect.left, y: collisionRect.top } : { x: 0, y: 0 };
    this.referenceCoordinates ??= currentCoordinates;
    const coordinateGetter = options.coordinateGetter ?? defaultKeyboardCoordinateGetter;
    const next = coordinateGetter(event, { active, context: context.current, currentCoordinates });
    if (!next) return;

    event.preventDefault();
    this.props.onMove({
      x: next.x - this.referenceCoordinates.x,
      y: next.y - this.referenceCoordinates.y,
    });
  };

  private handleCancel = (event?: Event) => {
    event?.preventDefault();
    this.detach();
    this.props.onCancel();
  };

  private detach() {
    this.doc.removeEventListener('keydown', this.handleKeyDown);
    this.win.removeEventListener('resize', this.handleCancel);
    this.win.removeEventListener('visibilitychange', this.handleCancel);
  }
}

export interface RenderedWidget {
  label: string;
  node: ReactNode;
  allowInertBypass?: boolean;
}

export function WorkspaceGrid({
  appearance,
  device,
  profile,
  editing,
  disabled,
  renderWidget,
  onChange,
  onRemoveWidget,
}: {
  appearance: TileAppearance;
  device: HomepageDevice;
  profile: WorkspaceLayoutProfile;
  editing: boolean;
  disabled: boolean;
  renderWidget: (item: WorkspaceWidgetItem) => RenderedWidget | null;
  onChange: (profile: WorkspaceLayoutProfile) => void;
  onRemoveWidget: (instanceId: string) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(1000);
  const [preview, setPreview] = useState<WorkspaceLayoutProfile | null>(null);
  const columns = homepageColumns(device);
  const stepX = (width + GAP) / columns;
  const metrics = useRef(stepX);
  metrics.current = stepX;

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 7 } }),
    useSensor(ImmediateKeyboardSensor, {
      coordinateGetter: (event, { currentCoordinates }) => {
        const shifts: Record<string, [number, number]> = {
          ArrowRight: [metrics.current, 0],
          ArrowLeft: [-metrics.current, 0],
          ArrowDown: [0, ROW + GAP],
          ArrowUp: [0, -ROW - GAP],
        };
        const shift = shifts[event.code];
        if (!shift) return undefined;
        event.preventDefault();
        return { x: currentCoordinates.x + shift[0], y: currentCoordinates.y + shift[1] };
      },
    }),
  );

  useEffect(() => {
    if (!ref.current) return;
    const observer = new ResizeObserver(entries => {
      const entry = entries[0];
      if (entry) setWidth(entry.contentRect.width);
    });
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);

  useEffect(() => setPreview(null), [device, profile, editing]);

  function moved(event: DragEndEvent) {
    const item = profile.items.find(candidate => candidate.id === event.active.id);
    return item
      ? placeWorkspaceWidget(
          profile,
          {
            ...item,
            x: item.x + Math.round(event.delta.x / stepX),
            y: item.y + Math.round(event.delta.y / (ROW + GAP)),
          },
          device,
        )
      : profile;
  }

  const displayed = preview ?? profile;

  return (
    <DndContext
      sensors={sensors}
      onDragMove={event => setPreview(moved(event))}
      onDragCancel={() => setPreview(null)}
      onDragEnd={event => {
        setPreview(null);
        onChange(moved(event));
      }}
    >
      <div
        ref={ref}
        className={`homepage-grid ${editing ? 'is-grid-editing' : ''}`}
        aria-label="我的主页组件"
        style={{ '--grid-columns': columns, '--grid-step-x': `${stepX}px` } as CSSProperties}
      >
        {displayed.items.map(item => {
          const content = renderWidget(item);
          if (!content) return null;
          return (
            <WorkspaceGridTile
              key={item.id}
              appearance={appearance.overrides[item.id] ?? appearance.defaults}
              item={item}
              label={content.label}
              allowInertBypass={content.allowInertBypass}
              editing={editing}
              disabled={disabled}
              stepX={stepX}
              onRemove={() => onRemoveWidget(item.id)}
              onResize={(w, h, commit) => {
                const original = profile.items.find(tile => tile.id === item.id);
                if (!original) return;
                const next = placeWorkspaceWidget(profile, { ...original, w, h }, device);
                if (commit) {
                  setPreview(null);
                  onChange(next);
                } else {
                  setPreview(next);
                }
              }}
              onCancel={() => setPreview(null)}
            >
              {content.node}
            </WorkspaceGridTile>
          );
        })}
      </div>
    </DndContext>
  );
}

function WorkspaceGridTile({
  appearance,
  item,
  label,
  allowInertBypass,
  children,
  editing,
  disabled,
  stepX,
  onRemove,
  onResize,
  onCancel,
}: {
  appearance: TileStyle | null;
  item: WorkspaceWidgetItem;
  label: string;
  allowInertBypass?: boolean;
  children: ReactNode;
  editing: boolean;
  disabled: boolean;
  stepX: number;
  onRemove: () => void;
  onResize: (w: number, h: number, commit: boolean) => void;
  onCancel: () => void;
}) {
  const drag = useDraggable({ id: item.id, disabled: !editing || disabled });
  const resize = useRef<{ pointer: number; x: number; y: number; w: number; h: number } | null>(null);
  const typeClass = item.type.split('.')[1] ?? item.type;

  return (
    <div
      ref={drag.setNodeRef}
      className={`homepage-grid-item tile-${typeClass} ${drag.isDragging ? 'is-dragging' : ''} ${appearance ? 'tile-customized' : ''}`}
      data-tile-id={item.id}
      data-widget-type={item.type}
      style={{
        ...(appearance ? tileStyleVariables(appearance) : {}),
        gridColumn: `${item.x + 1} / span ${item.w}`,
        gridRow: `${item.y + 1} / span ${item.h}`,
      }}
    >
      <div className="homepage-grid-content" inert={editing && !allowInertBypass ? true : undefined}>
        {children}
      </div>
      {editing && (
        <>
          <button
            ref={drag.setActivatorNodeRef}
            className="grid-drag-handle"
            aria-label={`移动${label}`}
            disabled={disabled}
            {...drag.attributes}
            {...drag.listeners}
          >
            <Grip size={16} />
            <span>{label}</span>
          </button>
          <button
            type="button"
            aria-label={`移除${label}`}
            title={`从当前工作空间移除「${label}」`}
            disabled={disabled}
            onClick={onRemove}
            className="absolute top-2.5 right-2.5 z-20 inline-flex size-7 items-center justify-center rounded-full border border-border/70 bg-popover/90 text-muted-foreground shadow-sm backdrop-blur-md transition-colors hover:bg-destructive hover:text-white"
          >
            <X size={14} />
          </button>
          <button
            className="grid-resize-handle"
            aria-label={`调整${label}大小`}
            title="拖动调整大小，或使用方向键"
            disabled={disabled}
            onPointerDown={event => {
              event.preventDefault();
              event.currentTarget.setPointerCapture(event.pointerId);
              resize.current = {
                pointer: event.pointerId,
                x: event.clientX,
                y: event.clientY,
                w: item.w,
                h: item.h,
              };
            }}
            onPointerMove={event => {
              const start = resize.current;
              if (start?.pointer === event.pointerId) {
                onResize(
                  start.w + Math.round((event.clientX - start.x) / stepX),
                  start.h + Math.round((event.clientY - start.y) / (ROW + GAP)),
                  false,
                );
              }
            }}
            onPointerUp={event => {
              const start = resize.current;
              if (!start || start.pointer !== event.pointerId) return;
              resize.current = null;
              onResize(
                start.w + Math.round((event.clientX - start.x) / stepX),
                start.h + Math.round((event.clientY - start.y) / (ROW + GAP)),
                true,
              );
            }}
            onPointerCancel={() => {
              resize.current = null;
              onCancel();
            }}
            onKeyDown={event => {
              const shift: Record<string, [number, number]> = {
                ArrowRight: [1, 0],
                ArrowLeft: [-1, 0],
                ArrowDown: [0, 1],
                ArrowUp: [0, -1],
              };
              const delta = shift[event.key];
              if (delta) {
                event.preventDefault();
                onResize(item.w + delta[0], item.h + delta[1], true);
              }
              if (event.key === 'Escape') {
                resize.current = null;
                onCancel();
              }
            }}
          >
            <MoveDiagonal2 size={16} />
          </button>
        </>
      )}
    </div>
  );
}
