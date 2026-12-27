import { IconCalendar, IconChevronDown, IconClock } from "@tabler/icons-react";
import { useEffect, useMemo, useState } from "react";
import { Button } from "@lilsbd/ui/components/button";
import { Calendar } from "@lilsbd/ui/components/calendar";
import { Input } from "@lilsbd/ui/components/input";
import { Popover, PopoverContent, PopoverTrigger } from "@lilsbd/ui/components/popover";
import { cn } from "@lilsbd/ui/lib/utils";
import {
  calendarDateToStudioDateKey,
  formatStudioDateKeyLong,
  studioDateKeyToCalendarDate,
} from "./social-constants";

export interface ScheduleDatePickerProps {
  dateStr: string;
  timeStr: string;
  minDateStr: string;
  studioTz: string;
  onChangeDate: (nextDateStr: string) => void;
  onChangeTime: (nextTimeStr: string) => void;
  disabled?: boolean;
  idPrefix?: string;
  className?: string;
}

export function ScheduleDatePicker({
  dateStr,
  timeStr,
  minDateStr,
  studioTz,
  onChangeDate,
  onChangeTime,
  disabled = false,
  idPrefix = "schedule",
  className,
}: ScheduleDatePickerProps) {
  const [open, setOpen] = useState(false);

  const selectedDate = useMemo(() => studioDateKeyToCalendarDate(dateStr), [dateStr]);
  const minDate = useMemo(() => studioDateKeyToCalendarDate(minDateStr), [minDateStr]);

  const [displayMonth, setDisplayMonth] = useState<Date>(
    () => selectedDate ?? minDate ?? new Date(),
  );

  useEffect(() => {
    if (selectedDate) {
      setDisplayMonth(selectedDate);
    } else if (minDate) {
      setDisplayMonth(minDate);
    }
  }, [selectedDate, minDate, open]);

  const baseYear = minDate?.getFullYear() ?? new Date().getFullYear();
  const startMonth = useMemo(() => new Date(baseYear - 1, 0, 1), [baseYear]);
  const endMonth = useMemo(() => new Date(baseYear + 3, 11, 31), [baseYear]);

  return (
    <div className={cn("flex flex-wrap items-center gap-2", className)}>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          render={
            <Button
              type="button"
              id={`${idPrefix}-date-trigger`}
              variant="outline"
              disabled={disabled}
              aria-label="Scheduled date"
              className="h-9 min-w-[190px] flex-1 justify-between gap-2 border-input bg-input/30 px-3 font-normal text-foreground hover:bg-input/50"
            />
          }
        >
          <span className="inline-flex items-center gap-2 truncate">
            <IconCalendar className="size-4 shrink-0 text-violet-300" />
            <span className="truncate text-xs font-medium">
              {formatStudioDateKeyLong(dateStr)}
            </span>
          </span>
          <IconChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
        </PopoverTrigger>
        <PopoverContent
          align="start"
          sideOffset={6}
          className="z-[60] w-auto border border-border/80 bg-popover p-0 shadow-2xl"
        >
          <Calendar
            mode="single"
            captionLayout="dropdown"
            selected={selectedDate}
            month={displayMonth}
            onMonthChange={setDisplayMonth}
            startMonth={startMonth}
            endMonth={endMonth}
            disabled={(day) =>
              Boolean(minDateStr) && calendarDateToStudioDateKey(day) < minDateStr
            }
            onSelect={(day) => {
              if (!day) return;
              const nextKey = calendarDateToStudioDateKey(day);
              if (minDateStr && nextKey < minDateStr) return;
              onChangeDate(nextKey);
              setOpen(false);
            }}
          />
          <div className="flex items-center justify-between border-t border-border/70 px-3 py-2 text-[0.7rem] text-muted-foreground">
            <span>Timezone: {studioTz}</span>
            {minDateStr ? (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() => {
                  const todayCal = studioDateKeyToCalendarDate(minDateStr);
                  if (todayCal) setDisplayMonth(todayCal);
                  onChangeDate(minDateStr);
                  setOpen(false);
                }}
              >
                Today
              </Button>
            ) : null}
          </div>
        </PopoverContent>
      </Popover>

      <div className="relative flex items-center">
        <IconClock
          aria-hidden="true"
          className="pointer-events-none absolute left-2.5 size-3.5 text-muted-foreground"
        />
        <Input
          id={`${idPrefix}-time`}
          type="time"
          aria-label="Scheduled time"
          disabled={disabled}
          value={timeStr}
          onChange={(e) => onChangeTime(e.target.value)}
          className="h-9 w-[124px] pl-8 font-mono text-xs"
        />
      </div>
    </div>
  );
}
