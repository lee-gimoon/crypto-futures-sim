const PCT_OPTIONS = [25, 50, 75, 100] as const;
const MARKERS = [0, 25, 50, 75, 100] as const;

export interface OrderQtySliderProps {
  percent: number;
  disabled?: boolean;
  onChangePercent: (percent: number) => void;
}

export function OrderQtySlider({
  percent,
  disabled = false,
  onChangePercent,
}: OrderQtySliderProps) {
  const clamped = Math.min(100, Math.max(0, Math.round(percent)));

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between text-[10px]">
        <span className="text-[#848E9C]">주문 비중 (Size)</span>
        <span
          data-testid="order-slider-percent"
          className={`font-semibold tabular-nums ${
            clamped > 0 ? 'text-[#F0B90B]' : 'text-[#848E9C]'
          }`}
        >
          {clamped}%
        </span>
      </div>

      <div className="relative flex h-5 items-center">
        <div className="pointer-events-none relative h-1 w-full rounded-full bg-[#2B3139]">
          <div
            className="h-full rounded-full bg-[#F0B90B] transition-[width] duration-75"
            style={{ width: `${clamped}%` }}
          />
          {MARKERS.map((mark) => (
            <span
              key={mark}
              style={{ left: `${mark}%` }}
              className={`absolute top-1/2 h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full border transition ${
                clamped >= mark
                  ? 'border-[#F0B90B] bg-[#F0B90B]'
                  : 'border-[#474D57] bg-[#0B0E11]'
              }`}
            />
          ))}
        </div>
        <input
          type="range"
          min={0}
          max={100}
          step={1}
          value={clamped}
          disabled={disabled}
          data-testid="order-qty-slider"
          aria-label="주문 비중 슬라이더"
          onChange={(e) => onChangePercent(Number(e.target.value))}
          className="absolute inset-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-not-allowed"
        />
      </div>

      <div className="grid grid-cols-4 gap-1.5">
        {PCT_OPTIONS.map((pct) => {
          const isActive = clamped === pct;
          return (
            <button
              key={pct}
              type="button"
              data-testid={`order-pct-${pct}`}
              onClick={() => onChangePercent(pct)}
              className={`rounded border py-1 text-[11px] font-medium tabular-nums transition ${
                isActive
                  ? 'border-[#F0B90B] bg-[#F0B90B]/15 text-[#F0B90B]'
                  : 'border-[#2B3139] bg-[#0B0E11] text-[#848E9C] hover:border-[#F0B90B]/60 hover:text-[#EAECEF]'
              }`}
            >
              {pct}%
            </button>
          );
        })}
      </div>
    </div>
  );
}
