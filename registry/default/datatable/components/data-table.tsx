"use client"

import {
  Column,
  ColumnDef,
  ColumnPinningState,
  flexRender,
  Header,
  getCoreRowModel,
  getPaginationRowModel,
  getSortedRowModel,
  SortingState,
  useReactTable,
} from "@tanstack/react-table"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import React from "react"
import { DataTablePagination } from "@/components/datatable/data-table-pagination"
import { SkeletonTable } from "@/components/datatable/skeleton-table"
import {
  ArrowDown,
  ArrowLeftToLine,
  ArrowRightToLine,
  ArrowUp,
  ArrowUpDown,
  Minus,
  Pin,
  PinOff,
} from "lucide-react"
import { cn } from "@/lib/utils"

type ExtendedColumnDef<TData, TValue> = ColumnDef<TData, TValue> & {
  sortable?: boolean
  /** Extra classes for the header cell, e.g. "w-[240px]" or "min-w-[180px]" */
  headerClassName?: string
  /** Freeze this column on first render */
  pinned?: "left" | "right"
}

// Opaque backgrounds for frozen cells (they sit on top of scrolled content)
const PINNED_HEAD_BG = "bg-[color-mix(in_oklab,var(--color-muted)_50%,var(--color-card))]"
const PINNED_CELL_BG = "bg-card group-hover/row:bg-[color-mix(in_oklab,var(--color-muted)_50%,var(--color-card))]"
const PINNED_CELL_SELECTED_BG =
  "bg-[color-mix(in_oklab,var(--color-primary)_3%,var(--color-card))] group-hover/row:bg-[color-mix(in_oklab,var(--color-primary)_6%,var(--color-card))]"

/** Small menu in the header to freeze / unfreeze a column. */
function PinMenu<TData>({
  column,
  onPin,
}: {
  column: Column<TData, unknown>
  onPin: (side: "left" | "right" | false) => void
}) {
  const [open, setOpen] = React.useState(false)
  const ref = React.useRef<HTMLDivElement>(null)
  const pinned = column.getIsPinned()

  React.useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false)
    document.addEventListener("mousedown", onDown)
    document.addEventListener("keydown", onKey)
    return () => {
      document.removeEventListener("mousedown", onDown)
      document.removeEventListener("keydown", onKey)
    }
  }, [open])

  const items = [
    { side: "left" as const, label: "Freeze left", icon: ArrowLeftToLine },
    { side: "right" as const, label: "Freeze right", icon: ArrowRightToLine },
    ...(pinned ? [{ side: false as const, label: "Unfreeze", icon: PinOff }] : []),
  ].filter((i) => i.side !== pinned)

  return (
    <div ref={ref} className="relative shrink-0">
      <button
        type="button"
        aria-label={pinned ? "Column frozen, change" : "Freeze column"}
        aria-expanded={open}
        title={pinned ? `Frozen ${pinned}` : "Freeze column"}
        onClick={() => setOpen((o) => !o)}
        className={cn(
          "flex h-6 w-6 items-center justify-center rounded-md outline-none transition-all",
          "hover:bg-muted hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring/50",
          pinned || open
            ? "text-primary opacity-100"
            : "text-muted-foreground/60 opacity-0 group-hover/th:opacity-100"
        )}
      >
        <Pin className={cn("h-3.5 w-3.5", pinned && "fill-current")} />
      </button>
      {open && (
        <div
          role="menu"
          className="absolute right-0 top-full z-30 mt-1 w-40 rounded-md border bg-popover p-1 text-popover-foreground shadow-md"
        >
          {items.map(({ side, label, icon: Icon }) => (
            <button
              key={label}
              type="button"
              role="menuitem"
              onClick={() => {
                onPin(side)
                setOpen(false)
              }}
              className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-xs font-medium normal-case tracking-normal hover:bg-muted"
            >
              <Icon className="h-3.5 w-3.5 text-muted-foreground" />
              {label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

/**
 * Header label: long names wrap to max 2 lines (full text in tooltip),
 * sort icon sits in a fixed slot so headers stay aligned.
 * Sort cycles: none → asc → desc → none.
 */
function HeaderLabel<TData>({
  header,
  isGroup,
  onSort,
}: {
  header: Header<TData, unknown>
  isGroup: boolean
  onSort: (sorting: SortingState) => void
}) {
  const column = header.column
  const canSort = column.getCanSort()
  const sorted = column.getIsSorted()
  const rawHeader = column.columnDef.header
  const title = typeof rawHeader === "string" ? rawHeader : undefined

  const label = (
    <span
      title={title}
      className={cn(
        "line-clamp-2 max-w-[14rem] break-words text-xs font-semibold uppercase leading-snug tracking-wider",
        isGroup ? "text-center" : "text-left"
      )}
    >
      {flexRender(rawHeader, header.getContext())}
    </span>
  )

  if (!canSort) {
    return (
      <div className={cn("flex items-center px-1", isGroup && "justify-center")}>{label}</div>
    )
  }

  const handleSort = () => {
    if (!sorted) onSort([{ id: column.id, desc: false }])
    else if (sorted === "asc") onSort([{ id: column.id, desc: true }])
    else onSort([])
  }

  const Icon = sorted === "asc" ? ArrowUp : sorted === "desc" ? ArrowDown : ArrowUpDown

  return (
    <button
      type="button"
      onClick={handleSort}
      title={
        (title ? title + " — " : "") +
        (!sorted ? "Sort ascending" : sorted === "asc" ? "Sort descending" : "Clear sort")
      }
      className={cn(
        "group/sort flex w-full select-none items-center justify-between gap-2 rounded-md px-1 py-1 text-left outline-none transition-colors",
        "hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50",
        sorted ? "text-foreground" : "text-muted-foreground"
      )}
    >
      {label}
      <span
        className={cn(
          "flex h-5 w-5 shrink-0 items-center justify-center rounded transition-colors",
          sorted
            ? "bg-primary/10 text-primary"
            : "text-muted-foreground/40 group-hover/sort:text-muted-foreground"
        )}
      >
        <Icon className="h-3.5 w-3.5" />
      </span>
    </button>
  )
}

interface DataTableProps<TData, TValue> {
  columns: ExtendedColumnDef<TData, TValue>[]
  data: TData[]
  pagination?: {
    pageSizeOptions?: number[]
    initialPageSize?: number
    initialPageIndex?: number
    onPaginationChange?: (pagination: { pageIndex: number; pageSize: number }) => void
    totalData?: number
  }
  loading?: boolean
  onSortingChange?: (sorting: SortingState) => void
  isSequenceNumber?: boolean
  isSelect?: boolean
  onSelect?: (selected: TData[]) => void
  /** Show the freeze (pin) button in column headers. Default true */
  enableColumnPinning?: boolean
  onColumnPinningChange?: (pinning: ColumnPinningState) => void
}

export function DataTable<TData, TValue>({
  columns,
  data,
  pagination,
  loading,
  onSortingChange,
  isSequenceNumber = true,
  isSelect = false,
  onSelect,
  enableColumnPinning = true,
  onColumnPinningChange,
}: DataTableProps<TData, TValue>) {
  const calculatedPageCount =
    pagination?.totalData !== undefined && pagination.initialPageSize !== undefined
      ? Math.ceil(pagination.totalData / pagination.initialPageSize)
      : undefined

  const [sorting, setSorting] = React.useState<SortingState>([])
  const [isRender, setIsRender] = React.useState(false)
  const [trigerCheck, setTrigerCheck] = React.useState<TData[]>()

  // ─── Column freezing ───────────────────────────────────────────────────────
  const [userPinning, setUserPinning] = React.useState<ColumnPinningState>(() => {
    const ids = (side: "left" | "right") =>
      columns
        .filter((c) => c.pinned === side)
        .map((c: any) => (c.id ?? c.accessorKey) as string)
        .filter(Boolean)
    return { left: ids("left"), right: ids("right") }
  })

  // select (+ "No" when something is frozen left) always stay at the far left
  const columnPinning = React.useMemo<ColumnPinningState>(() => {
    const userLeft = (userPinning.left ?? []).filter((id) => id !== "select" && id !== "no")
    return {
      left: [
        ...(isSelect ? ["select"] : []),
        ...(isSequenceNumber && userLeft.length ? ["no"] : []),
        ...userLeft,
      ],
      right: userPinning.right ?? [],
    }
  }, [userPinning, isSelect, isSequenceNumber])

  const pinColumn = (id: string, side: "left" | "right" | false) => {
    const left = (userPinning.left ?? []).filter((c) => c !== id)
    const right = (userPinning.right ?? []).filter((c) => c !== id)
    const next = {
      left: side === "left" ? [...left, id] : left,
      right: side === "right" ? [id, ...right] : right,
    }
    setUserPinning(next)
    onColumnPinningChange?.(next)
  }

  // Sticky offsets are measured from the real header widths
  const tableRef = React.useRef<HTMLTableElement>(null)
  const headRefs = React.useRef(new Map<string, HTMLTableCellElement>())
  const [offsets, setOffsets] = React.useState<Record<string, number>>({})
  const [scroll, setScroll] = React.useState({ start: false, end: false })

  const [paginationState, setPaginationState] = React.useState(
    pagination
      ? {
          pageIndex: pagination.initialPageIndex ? pagination.initialPageIndex - 1 : 0,
          pageSize: pagination.initialPageSize ?? 10,
        }
      : undefined
  )

  const table = useReactTable({
    data: data ?? [],
    columns: [],
    manualPagination: calculatedPageCount !== undefined,
    manualSorting: !!onSortingChange,
    enableMultiSort: false,
    pageCount: calculatedPageCount,
    initialState: {
      pagination: pagination
        ? {
            pageIndex: pagination.initialPageIndex ? pagination.initialPageIndex - 1 : 0,
            pageSize: pagination.initialPageSize ?? 10,
          }
        : undefined,
    },
    state: {
      pagination: paginationState,
      sorting,
      columnPinning,
    },
    enableColumnPinning: true,
    getCoreRowModel: getCoreRowModel(),
    getPaginationRowModel: pagination ? getPaginationRowModel() : undefined,
    onPaginationChange: pagination
      ? (updater) => {
          setPaginationState((prev: any) => {
            const next = typeof updater === "function" ? updater(prev) : updater

            if (next.pageIndex === prev?.pageIndex && next.pageSize === prev.pageSize) {
              return prev
            }

            pagination.onPaginationChange?.({
              pageIndex: next.pageIndex + 1,
              pageSize: next.pageSize,
            })

            return next
          })
        }
      : undefined,
    onSortingChange: (updater) => {
      const newSorting = typeof updater === "function" ? updater(sorting) : updater
      setSorting(newSorting)
      onSortingChange?.(newSorting)
    },
    getSortedRowModel: getSortedRowModel(),
  })

  React.useEffect(() => {
    if (!pagination) return

    setPaginationState({
      pageIndex: pagination.initialPageIndex ? pagination.initialPageIndex - 1 : 0,
      pageSize: pagination.initialPageSize ?? 10,
    })
  }, [pagination?.initialPageIndex, pagination?.initialPageSize])

  const modifiedColumns = React.useMemo(() => {
    return [
      ...(isSelect
        ? [
            {
              id: "select",
              header: () => null,
              cell: ({ row }: any) => {
                const isSelected = row.getIsSelected()
                return (
                  <div className="flex items-center justify-center">
                    <div
                      className={cn(
                        "relative flex h-[18px] w-[18px] shrink-0 cursor-pointer items-center justify-center rounded-[5px] border-2 transition-all duration-200",
                        isSelected
                          ? "border-primary bg-primary shadow-sm shadow-primary/25"
                          : "border-muted-foreground/30 bg-background hover:border-primary/60 hover:bg-primary/5"
                      )}
                      onClick={() => {
                        row.toggleSelected(!isSelected)
                        const selected = table.getSelectedRowModel().rows.map((r) => r.original)
                        setTrigerCheck(selected)
                        onSelect?.(selected)
                      }}
                      role="checkbox"
                      aria-checked={isSelected}
                      aria-label="Select row"
                    >
                      <svg
                        className={cn(
                          "h-3 w-3 text-primary-foreground transition-all duration-200",
                          isSelected ? "scale-100 opacity-100" : "scale-0 opacity-0"
                        )}
                        fill="none"
                        viewBox="0 0 24 24"
                        stroke="currentColor"
                        strokeWidth={3}
                      >
                        <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                      </svg>
                    </div>
                  </div>
                )
              },
              enableSorting: false,
              enableHiding: false,
            },
          ]
        : []),
      ...(isSequenceNumber
        ? [
            {
              header: "No",
              accessorKey: "no",
              cell: ({ row, table: t }: any) => {
                const pageIndex = paginationState?.pageIndex ?? 0
                const pageSize = paginationState?.pageSize ?? 10
                // position in the currently displayed (sorted) rows, not the original data index
                const position = t.getRowModel().rows.findIndex((r: any) => r.id === row.id)
                const index = position + pageIndex * pageSize + 1
                return (
                  <span className="text-xs font-medium text-muted-foreground tabular-nums">
                    {index}
                  </span>
                )
              },
              enableSorting: false,
            },
          ]
        : []),
      ...columns.map((col: any) => ({
        ...col,
        columns: Array.isArray(col.columns)
          ? col.columns.map((child: any) => ({
              ...child,
              enableSorting: child.sortable ?? false,
            }))
          : undefined,
        enableSorting: col.sortable ?? false,
      })),
    ]
  }, [table, columns, isSelect, isSequenceNumber, paginationState])

  table.setOptions((prev) => ({
    ...prev,
    columns: modifiedColumns,
  }))

  // Keep the latest onSelect in a ref: an inline callback changes every parent render,
  // and re-running the effect on that would loop (onSelect → parent setState → new onSelect)
  const onSelectRef = React.useRef(onSelect)
  onSelectRef.current = onSelect

  React.useEffect(() => {
    setIsRender(true)
    if (!isSelect || !isRender || !table.getRowModel().rows?.length) return

    const selectedRows = table?.getSelectedRowModel()?.rows?.map((row) => row?.original) ?? []
    onSelectRef.current?.(selectedRows)
  }, [table, isSelect, trigerCheck])

  React.useLayoutEffect(() => {
    const el = tableRef.current
    if (!el) return
    const container = el.parentElement

    const measure = () => {
      const next: Record<string, number> = {}
      let acc = 0
      for (const col of table.getLeftLeafColumns()) {
        next[col.id] = acc
        acc += headRefs.current.get(col.id)?.getBoundingClientRect().width ?? 0
      }
      acc = 0
      for (const col of [...table.getRightLeafColumns()].reverse()) {
        next[col.id] = acc
        acc += headRefs.current.get(col.id)?.getBoundingClientRect().width ?? 0
      }
      // ignore sub-pixel jitter so measuring never causes an update loop
      setOffsets((prev) =>
        Object.keys(next).length === Object.keys(prev).length &&
        Object.keys(next).every((k) => prev[k] !== undefined && Math.abs(prev[k]! - next[k]!) < 0.5)
          ? prev
          : next
      )
      if (container) {
        const start = container.scrollLeft > 0
        const end = container.scrollLeft + container.clientWidth < container.scrollWidth - 1
        setScroll((p) => (p.start === start && p.end === end ? p : { start, end }))
      }
    }

    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    container?.addEventListener("scroll", measure, { passive: true })
    return () => {
      ro.disconnect()
      container?.removeEventListener("scroll", measure)
    }
  })

  /** Sticky style + classes for a frozen column (header or body cell). */
  const pinProps = (column: Column<TData, unknown>, kind: "head" | "cell", selected = false) => {
    const side = column.getIsPinned()
    if (!side) return { style: undefined, className: "" }
    const leaves = column.getLeafColumns()
    const anchor = side === "left" ? leaves[0] : leaves[leaves.length - 1]
    const isEdge = side === "left" ? column.getIsLastColumn("left") : column.getIsFirstColumn("right")
    const showShadow = isEdge && (side === "left" ? scroll.start : scroll.end)
    return {
      style: { position: "sticky" as const, [side]: offsets[anchor?.id ?? column.id] ?? 0 },
      className: cn(
        kind === "head" ? cn("z-20", PINNED_HEAD_BG) : cn("z-10", selected ? PINNED_CELL_SELECTED_BG : PINNED_CELL_BG),
        // opaque borders so scrolled content never shows through
        "transition-shadow border-r-border border-b-border",
        showShadow &&
          (side === "left"
            ? "shadow-[6px_0_8px_-6px_rgb(0_0_0/0.25)]"
            : "shadow-[-6px_0_8px_-6px_rgb(0_0_0/0.25)]")
      ),
    }
  }

  if (loading)
    return <SkeletonTable table={table} columnCount={modifiedColumns.length} rowCount={12} />

  const indexEnd = table.getHeaderGroups().length - 1
  const selectedCount = table.getSelectedRowModel().rows.length
  const isAllSelected = table.getIsAllPageRowsSelected()
  const isSomeSelected = table.getIsSomePageRowsSelected()

  return (
    <div className="rounded-lg border bg-card shadow-sm overflow-hidden">
      {/* Selection indicator bar */}
      {isSelect && selectedCount > 0 && (
        <div className="flex items-center justify-between border-b bg-primary/5 px-4 py-2 transition-all duration-200">
          <div className="flex items-center gap-2">
            <div className="flex h-5 w-5 items-center justify-center rounded bg-primary">
              <svg 
                onClick={() => {
                table.toggleAllPageRowsSelected(false)
                setTrigerCheck([])
                onSelect?.([])
                }} 
                className="h-3 w-3 text-primary-foreground" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={3}
              >
                <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
              </svg>
            </div>
            <span className="text-sm font-medium text-primary">
              {selectedCount} row{selectedCount > 1 ? "s" : ""} selected
            </span>
          </div>
          <button
            onClick={() => {
              table.toggleAllPageRowsSelected(false)
              setTrigerCheck([])
              onSelect?.([])
            }}
            className="text-xs font-medium text-muted-foreground hover:text-foreground transition-colors"
          >
            Clear selection
          </button>
        </div>
      )}

      <Table ref={tableRef} className="border-separate border-spacing-0">
        <TableHeader className="bg-muted/50">
          {table.getHeaderGroups().map((headerGroup) => (
            <TableRow key={headerGroup.id} className="hover:bg-transparent border-0">
              {headerGroup.headers.map((header) => {
                const pin = pinProps(header.column, "head")
                const isLeaf = headerGroup.depth === indexEnd
                return (
                <TableHead
                  key={header.id}
                  ref={(el) => {
                    if (!isLeaf) return
                    if (el) headRefs.current.set(header.column.id, el)
                    else headRefs.current.delete(header.column.id)
                  }}
                  style={pin.style}
                  colSpan={header?.colSpan}
                  aria-sort={
                    header.column.getIsSorted() === "asc"
                      ? "ascending"
                      : header.column.getIsSorted() === "desc"
                        ? "descending"
                        : header.column.getCanSort()
                          ? "none"
                          : undefined
                  }
                  className={cn(
                    "group/th relative h-11 border-b border-b-border/60 py-1.5 align-middle whitespace-normal",
                    header.id === "select" && isSelect
                      ? "w-[52px]"
                      : "border-r border-r-border/40 last:border-r-0",
                    pin.className,
                    header.column.id === "no" && "w-14",
                    (header.column.columnDef as any).headerClassName
                  )}
                >
                  {header.id === "select" && isSelect && data !== undefined ? (
                    <div className="flex items-center justify-center">
                      <div
                        className={cn(
                          "relative flex h-[18px] w-[18px] shrink-0 cursor-pointer items-center justify-center rounded-[5px] border-2 transition-all duration-200",
                          isAllSelected
                            ? "border-primary bg-primary shadow-sm shadow-primary/25"
                            : isSomeSelected
                              ? "border-primary bg-primary/10"
                              : "border-muted-foreground/30 bg-background hover:border-primary/60"
                        )}
                        onClick={() => {
                          table.toggleAllPageRowsSelected(!isAllSelected)
                          const selected = table.getSelectedRowModel().rows.map((row) => row.original)
                          setTrigerCheck(selected)
                          onSelect?.(selected)
                        }}
                        role="checkbox"
                        aria-checked={isAllSelected ? true : isSomeSelected ? "mixed" : false}
                        aria-label="Select all"
                      >
                        {isAllSelected ? (
                          <svg
                            className="h-3 w-3 text-primary-foreground transition-all duration-200 scale-100 opacity-100"
                            fill="none"
                            viewBox="0 0 24 24"
                            stroke="currentColor"
                            strokeWidth={3}
                          >
                            <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                          </svg>
                        ) : isSomeSelected ? (
                          <Minus className="h-3 w-3 text-primary transition-all duration-200" />
                        ) : null}
                      </div>
                    </div>
                  ) : header.isPlaceholder ? null : (
                    <div className="flex items-center gap-1">
                      <div className="min-w-0 flex-1">
                        <HeaderLabel
                          header={header}
                          isGroup={!isLeaf}
                          onSort={(next) => {
                            setSorting(next)
                            onSortingChange?.(next)
                          }}
                        />
                      </div>
                      {enableColumnPinning &&
                        isLeaf &&
                        header.column.id !== "no" &&
                        header.column.getCanPin() && (
                          <PinMenu
                            column={header.column}
                            onPin={(side) => pinColumn(header.column.id, side)}
                          />
                        )}
                    </div>
                  )}
                </TableHead>
                )
              })}
            </TableRow>
          ))}
        </TableHeader>
        <TableBody className="[&_tr:last-child>td]:border-b-0">
          {table?.getRowModel().rows?.length ? (
            table?.getRowModel().rows.map((row) => {
              const isSelected = row.getIsSelected()
              return (
                <TableRow
                  key={row.id}
                  data-state={isSelected && "selected"}
                  className={cn(
                    "group/row border-0 transition-colors duration-150",
                    isSelected && "bg-primary/[0.03] hover:bg-primary/[0.06]"
                  )}
                >
                  {row.getVisibleCells().map((cell) => {
                    const pin = pinProps(cell.column, "cell", isSelected)
                    return (
                      <TableCell
                        key={cell.id}
                        style={pin.style}
                        className={cn(
                          "border-b border-b-border/70",
                          cell.column.id === "select"
                            ? "w-[52px]"
                            : "border-r border-r-border/40 last:border-r-0",
                          pin.className
                        )}
                      >
                        {flexRender(cell.column.columnDef.cell, cell.getContext())}
                      </TableCell>
                    )
                  })}
                </TableRow>
              )
            })
          ) : (
            <TableRow>
              <TableCell colSpan={modifiedColumns.length} className="h-32 text-center">
                <div className="flex flex-col items-center gap-2">
                  <div className="h-10 w-10 rounded-full bg-muted flex items-center justify-center">
                    <svg className="h-5 w-5 text-muted-foreground" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
                      <path strokeLinecap="round" strokeLinejoin="round" d="M20 13V6a2 2 0 00-2-2H6a2 2 0 00-2 2v7m16 0v5a2 2 0 01-2 2H6a2 2 0 01-2-2v-5m16 0h-2.586a1 1 0 00-.707.293l-2.414 2.414a1 1 0 01-.707.293h-3.172a1 1 0 01-.707-.293l-2.414-2.414A1 1 0 006.586 13H4" />
                    </svg>
                  </div>
                  <p className="text-sm font-medium text-muted-foreground">No results found</p>
                  <p className="text-xs text-muted-foreground/60">Try adjusting your filters</p>
                </div>
              </TableCell>
            </TableRow>
          )}
        </TableBody>
      </Table>

      {table?.getRowModel().rows?.length > 0 && pagination && (
        <DataTablePagination
          table={table}
          pageSizeOptions={pagination.pageSizeOptions ?? [10, 20, 30, 40, 50]}
          total_data={pagination?.totalData}
        />
      )}
    </div>
  )
}
