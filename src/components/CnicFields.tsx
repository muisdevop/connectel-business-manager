import { useEffect, useId, useLayoutEffect, useRef, useState, type ChangeEvent, type RefObject } from "react";
import {
  AlertCircle, CheckCircle2, ChevronRight, CreditCard, Eye, ImagePlus, Loader2, Pencil,
  Trash2, Upload, ZoomIn, ZoomOut,
} from "lucide-react";
import {
  CNIC_ERROR_MESSAGE, CNIC_HTML_PATTERN, compressImageToDataUrl,
  formatPakCnic, isMaskedCnic, isValidPakCnic,
} from "@/lib/cnic";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

type CnicSide = "front" | "back";

export function CnicAttachmentBadges({
  hasFront,
  hasBack,
  className,
}: {
  hasFront?: boolean;
  hasBack?: boolean;
  className?: string;
}) {
  if (!hasFront && !hasBack) return null;
  const label = hasFront && hasBack ? "Front & Back" : hasFront ? "Front" : "Back";
  return (
    <Badge
      variant="secondary"
      className={cn("gap-1 px-1.5 py-0 text-[10px] font-normal", className)}
      title={`CNIC images attached: ${label}`}
    >
      <CreditCard className="size-2.5 shrink-0" aria-hidden="true" />
      <span>{label}</span>
    </Badge>
  );
}

export function CnicImagePreviewDialog({
  open,
  onOpenChange,
  title,
  subtitle,
  src,
  alt,
  frontImage,
  backImage,
  activeSide,
  onSideChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  subtitle?: string;
  src: string;
  alt?: string;
  frontImage?: string;
  backImage?: string;
  activeSide?: CnicSide;
  onSideChange?: (side: CnicSide) => void;
}) {
  const [zoomed, setZoomed] = useState(false);

  useEffect(() => {
    if (!open) setZoomed(false);
  }, [open, activeSide, src]);

  const canSwitch = Boolean(frontImage && backImage && onSideChange && activeSide);
  const resolvedSrc = activeSide === "front" ? (frontImage || src) : activeSide === "back" ? (backImage || src) : src;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle className="flex flex-wrap items-center gap-2 pr-6">
            <span>{title}</span>
            {subtitle ? (
              <Badge variant="outline" className="font-mono text-xs font-normal">{subtitle}</Badge>
            ) : null}
          </DialogTitle>
          <DialogDescription>
            Inspect the uploaded CNIC image. Press Escape or click outside to close.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-wrap items-center justify-between gap-2">
          {canSwitch ? (
            <div className="inline-flex rounded-md border bg-muted/40 p-0.5" role="tablist" aria-label="CNIC side">
              <Button
                type="button"
                size="sm"
                role="tab"
                aria-selected={activeSide === "front"}
                variant={activeSide === "front" ? "secondary" : "ghost"}
                className="h-7 px-3 text-xs"
                onClick={() => onSideChange?.("front")}
              >
                CNIC Front
              </Button>
              <Button
                type="button"
                size="sm"
                role="tab"
                aria-selected={activeSide === "back"}
                variant={activeSide === "back" ? "secondary" : "ghost"}
                className="h-7 px-3 text-xs"
                onClick={() => onSideChange?.("back")}
              >
                CNIC Back
              </Button>
            </div>
          ) : <div />}

          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-7 gap-1.5 text-xs"
            onClick={() => setZoomed((z) => !z)}
            aria-pressed={zoomed}
          >
            {zoomed ? <ZoomOut className="size-3.5" /> : <ZoomIn className="size-3.5" />}
            {zoomed ? "Fit to dialog" : "Zoom in"}
          </Button>
        </div>

        <div className={cn(
          "overflow-auto rounded-lg border bg-muted/30 p-2",
          zoomed ? "max-h-[70vh]" : "flex max-h-[70vh] items-center justify-center",
        )}>
          {resolvedSrc ? (
            <img
              src={resolvedSrc}
              alt={alt || title}
              className={cn(
                "rounded-md transition-transform",
                zoomed ? "min-w-[140%] max-w-none cursor-zoom-out" : "max-h-[65vh] w-full cursor-zoom-in object-contain",
              )}
              onClick={() => setZoomed((z) => !z)}
            />
          ) : (
            <p className="py-12 text-center text-sm text-muted-foreground">No image available.</p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function CnicImageSlot({
  side,
  label,
  value,
  loading,
  disabled,
  onChange,
  onPreview,
}: {
  side: CnicSide;
  label: string;
  value: string;
  loading?: boolean;
  disabled?: boolean;
  onChange: (dataUrl: string) => void;
  onPreview: (side: CnicSide) => void;
}) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [compressing, setCompressing] = useState(false);
  const [slotError, setSlotError] = useState<string | null>(null);
  const inputId = useId();

  async function handleFileChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setSlotError(null);
    setCompressing(true);
    try {
      const dataUrl = await compressImageToDataUrl(file);
      onChange(dataUrl);
    } catch (err) {
      setSlotError(err instanceof Error ? err.message : "Could not process this image.");
    } finally {
      setCompressing(false);
    }
  }

  const busy = compressing || Boolean(loading);

  return (
    <div className="flex flex-col gap-2 rounded-lg border bg-background p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-foreground">{label}</span>
        {value ? (
          <Badge variant="outline" className="border-emerald-500/30 bg-emerald-500/10 text-[10px] font-medium text-emerald-700 dark:text-emerald-400">
            <CheckCircle2 className="mr-1 size-2.5" aria-hidden="true" />
            Ready
          </Badge>
        ) : (
          <span className="text-[11px] text-muted-foreground">Optional</span>
        )}
      </div>

      <input
        ref={inputRef}
        id={inputId}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        disabled={disabled || busy}
        onChange={(e) => void handleFileChange(e)}
        className="sr-only"
        aria-label={`Upload ${label}`}
      />

      <div className="relative flex aspect-[1.58/1] w-full items-center justify-center overflow-hidden rounded-md border border-dashed border-border/80 bg-muted/25">
        {busy ? (
          <div className="flex flex-col items-center gap-1.5 px-3 text-center text-xs text-muted-foreground">
            <Loader2 className="size-5 animate-spin text-primary" aria-hidden="true" />
            <span>{compressing ? "Compressing image…" : "Loading saved image…"}</span>
          </div>
        ) : value ? (
          <button
            type="button"
            onClick={() => onPreview(side)}
            className="group relative h-full w-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            aria-label={`Preview ${label}`}
          >
            <img
              src={value}
              alt={label}
              className="h-full w-full object-cover"
            />
            <span className="absolute inset-0 flex items-center justify-center bg-black/0 text-white opacity-0 transition-all group-hover:bg-black/40 group-hover:opacity-100 group-focus-visible:bg-black/40 group-focus-visible:opacity-100">
              <span className="inline-flex items-center gap-1 rounded-full bg-black/70 px-2.5 py-1 text-xs font-medium">
                <Eye className="size-3.5" aria-hidden="true" /> Preview
              </span>
            </span>
          </button>
        ) : (
          <button
            type="button"
            disabled={disabled}
            onClick={() => inputRef.current?.click()}
            className="flex h-full w-full flex-col items-center justify-center gap-1.5 px-3 text-center text-xs text-muted-foreground transition-colors hover:bg-muted/40 hover:text-foreground disabled:pointer-events-none disabled:opacity-50"
          >
            <ImagePlus className="size-6 opacity-60" aria-hidden="true" />
            <span className="font-medium">Click to upload {label}</span>
            <span className="text-[11px] opacity-80">JPEG, PNG or WebP · Auto-compressed</span>
          </button>
        )}
      </div>

      {slotError ? (
        <p role="alert" className="flex items-start gap-1.5 text-xs text-destructive">
          <AlertCircle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <span>{slotError}</span>
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-1.5">
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-7 flex-1 gap-1.5 px-2.5 text-xs"
          disabled={disabled || busy}
          onClick={() => inputRef.current?.click()}
        >
          <Upload className="size-3.5" aria-hidden="true" />
          {value ? "Replace" : "Upload"}
        </Button>
        {value ? (
          <>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 gap-1 px-2 text-xs"
              disabled={busy}
              onClick={() => onPreview(side)}
              aria-label={`Zoom ${label}`}
            >
              <ZoomIn className="size-3.5" aria-hidden="true" />
              <span className="sr-only sm:not-sr-only">Zoom</span>
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-7 gap-1 px-2 text-xs text-destructive hover:text-destructive"
              disabled={disabled || busy}
              onClick={() => { setSlotError(null); onChange(""); }}
              aria-label={`Remove ${label}`}
            >
              <Trash2 className="size-3.5" aria-hidden="true" />
              <span className="sr-only sm:not-sr-only">Remove</span>
            </Button>
          </>
        ) : null}
      </div>
    </div>
  );
}

export function CnicFields({
  cnic,
  onCnicChange,
  frontImage,
  backImage,
  hasFront,
  hasBack,
  onFrontImageChange,
  onBackImageChange,
  loadingImages = false,
  limited = false,
  disabled = false,
  submitted = false,
  maskedUnchanged = false,
  defaultOpen = false,
  cnicInputRef,
}: {
  cnic: string;
  onCnicChange: (value: string) => void;
  frontImage: string;
  backImage: string;
  hasFront?: boolean;
  hasBack?: boolean;
  onFrontImageChange: (dataUrl: string) => void;
  onBackImageChange: (dataUrl: string) => void;
  loadingImages?: boolean;
  limited?: boolean;
  disabled?: boolean;
  submitted?: boolean;
  maskedUnchanged?: boolean;
  defaultOpen?: boolean;
  cnicInputRef?: RefObject<HTMLInputElement | null>;
}) {
  const inputId = useId();
  const hintId = useId();
  const errorId = useId();
  const detailsRef = useRef<HTMLDetailsElement | null>(null);

  const [hasInteracted, setHasInteracted] = useState(false);
  const [hasBlurred, setHasBlurred] = useState(false);
  const [liveMessage, setLiveMessage] = useState("");
  const [previewSide, setPreviewSide] = useState<CnicSide | null>(null);
  const announceTimerRef = useRef<number | null>(null);
  const prevShowErrorRef = useRef(false);

  // Reset interaction flags when value is cleared externally (e.g. dialog reopened).
  useEffect(() => {
    if (!cnic && !submitted) {
      setHasInteracted(false);
      setHasBlurred(false);
      setLiveMessage("");
    }
  }, [cnic, submitted]);

  const valid = maskedUnchanged || isValidPakCnic(cnic);
  const showError = !valid && ((hasInteracted && hasBlurred) || submitted);

  useLayoutEffect(() => {
    if (detailsRef.current && defaultOpen) {
      detailsRef.current.open = true;
    }
  }, [defaultOpen]);

  useLayoutEffect(() => {
    if (submitted && !valid && detailsRef.current) {
      detailsRef.current.open = true;
    }
  }, [submitted, valid]);

  useEffect(() => {
    if (announceTimerRef.current !== null) {
      window.clearTimeout(announceTimerRef.current);
      announceTimerRef.current = null;
    }
    if (showError && !prevShowErrorRef.current && !submitted) {
      // Announce after a short pause so AT finishes announcing the newly focused control first.
      announceTimerRef.current = window.setTimeout(() => {
        setLiveMessage(`CNIC Number: ${CNIC_ERROR_MESSAGE}`);
      }, 400);
    } else if (!showError) {
      setLiveMessage("");
    }
    prevShowErrorRef.current = showError;
    return () => {
      if (announceTimerRef.current !== null) {
        window.clearTimeout(announceTimerRef.current);
      }
    };
  }, [showError, submitted]);

  if (limited) return null;

  function handleCnicInput(e: ChangeEvent<HTMLInputElement>) {
    const raw = e.target.value;
    setHasInteracted(true);
    onCnicChange(formatPakCnic(raw));
  }

  function handleCnicBlur() {
    setHasBlurred(true);
    if (cnic.trim() && !maskedUnchanged) {
      setHasInteracted(true);
    }
  }

  const previewSrc = previewSide === "front" ? frontImage : previewSide === "back" ? backImage : "";
  const previewTitle = previewSide === "front" ? "CNIC Front" : "CNIC Back";
  const showFrontBadge = hasFront ?? Boolean(frontImage);
  const showBackBadge = hasBack ?? Boolean(backImage);
  const trimmedCnic = cnic.trim();

  return (
    <>
      <details
        ref={detailsRef}
        className="cnic-disclosure group overflow-hidden rounded-lg border bg-muted/20"
      >
        <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-2 px-3 py-2.5 select-none transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
          <span className="flex items-center gap-1.5 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
            <ChevronRight
              className="size-3.5 shrink-0 text-muted-foreground transition-transform duration-200 group-open:rotate-90 motion-reduce:transition-none"
              aria-hidden="true"
            />
            <CreditCard className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
            <span>Pakistani CNIC &amp; Identity Images</span>
          </span>
          <span className="flex flex-wrap items-center gap-1.5">
            {trimmedCnic ? (
              <Badge variant="outline" className="font-mono text-[10px] font-normal">
                {trimmedCnic}
              </Badge>
            ) : null}
            <CnicAttachmentBadges hasFront={showFrontBadge} hasBack={showBackBadge} />
            {!trimmedCnic && !showFrontBadge && !showBackBadge ? (
              <span className="text-[11px] font-normal text-muted-foreground">Optional</span>
            ) : null}
            <span className="text-[11px] font-medium text-muted-foreground">
              <span className="group-open:hidden">Show</span>
              <span className="hidden group-open:inline">Hide</span>
            </span>
          </span>
        </summary>

        <div className="space-y-3 border-t border-border/60 p-3">
          <div className="space-y-1.5">
            <Label htmlFor={inputId}>CNIC Number</Label>
            <span id={hintId} className="block text-xs text-muted-foreground">
              Optional · 13-digit Pakistani CNIC formatted as 12345-1234567-1
              {maskedUnchanged ? " (currently masked — type 13 digits to replace)" : ""}
            </span>
            <Input
              ref={cnicInputRef}
              id={inputId}
              type="text"
              inputMode="numeric"
              maxLength={15}
              pattern={maskedUnchanged ? undefined : CNIC_HTML_PATTERN}
              autoComplete="off"
              placeholder="12345-1234567-1"
              value={cnic}
              disabled={disabled}
              onChange={handleCnicInput}
              onBlur={handleCnicBlur}
              onInvalid={(e) => {
                e.preventDefault();
                setHasInteracted(true);
                setHasBlurred(true);
                if (detailsRef.current) detailsRef.current.open = true;
                e.currentTarget.focus();
              }}
              aria-invalid={showError ? "true" : "false"}
              aria-describedby={showError ? `${hintId} ${errorId}` : hintId}
              className={cn(
                "font-mono",
                showError && "border-destructive bg-destructive/5 focus-visible:ring-destructive/30",
                !showError && trimmedCnic && valid && !isMaskedCnic(cnic) && "border-emerald-600/60 dark:border-emerald-500/50",
              )}
            />
            {showError ? (
              <p id={errorId} className="flex items-center gap-1.5 text-xs font-medium text-destructive">
                <AlertCircle className="size-3.5 shrink-0" aria-hidden="true" />
                <span>{CNIC_ERROR_MESSAGE}</span>
              </p>
            ) : null}
            <div aria-live="polite" className="sr-only">
              {liveMessage}
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <CnicImageSlot
              side="front"
              label="CNIC Front"
              value={frontImage}
              loading={loadingImages}
              disabled={disabled}
              onChange={onFrontImageChange}
              onPreview={(s) => setPreviewSide(s)}
            />
            <CnicImageSlot
              side="back"
              label="CNIC Back"
              value={backImage}
              loading={loadingImages}
              disabled={disabled}
              onChange={onBackImageChange}
              onPreview={(s) => setPreviewSide(s)}
            />
          </div>
        </div>
      </details>

      <CnicImagePreviewDialog
        open={previewSide !== null && Boolean(previewSrc)}
        onOpenChange={(next) => { if (!next) setPreviewSide(null); }}
        title={previewTitle}
        subtitle={cnic || undefined}
        src={previewSrc}
        alt={previewTitle}
        frontImage={frontImage || undefined}
        backImage={backImage || undefined}
        activeSide={previewSide ?? undefined}
        onSideChange={(s) => setPreviewSide(s)}
      />
    </>
  );
}

export function CnicCardSection({
  cnic,
  frontImage,
  backImage,
  customerName,
  canEdit = false,
  defaultOpen = false,
  onEdit,
  onQuickSaveImages,
}: {
  cnic: string;
  frontImage: string;
  backImage: string;
  customerName: string;
  canEdit?: boolean;
  defaultOpen?: boolean;
  onEdit?: () => void;
  onQuickSaveImages?: (patch: { cnic_front_image?: string; cnic_back_image?: string }) => Promise<void>;
}) {
  const contentId = useId();
  const contentRef = useRef<HTMLDivElement | null>(null);
  const [expanded, setExpanded] = useState(defaultOpen);
  const [previewSide, setPreviewSide] = useState<CnicSide | null>(null);
  const [busySide, setBusySide] = useState<CnicSide | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const frontInputRef = useRef<HTMLInputElement | null>(null);
  const backInputRef = useRef<HTMLInputElement | null>(null);

  useLayoutEffect(() => {
    const el = contentRef.current;
    if (!el) return;
    if (expanded) el.removeAttribute("hidden");
    else el.setAttribute("hidden", "until-found");
  }, [expanded]);

  useEffect(() => {
    const el = contentRef.current;
    if (!el) return;
    const onBeforeMatch = () => setExpanded(true);
    el.addEventListener("beforematch", onBeforeMatch);
    return () => el.removeEventListener("beforematch", onBeforeMatch);
  }, []);

  async function handleQuickUpload(side: CnicSide, e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !onQuickSaveImages) return;
    setUploadError(null);
    setBusySide(side);
    try {
      const dataUrl = await compressImageToDataUrl(file);
      await onQuickSaveImages(side === "front" ? { cnic_front_image: dataUrl } : { cnic_back_image: dataUrl });
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : "Could not save CNIC image.");
    } finally {
      setBusySide(null);
    }
  }

  async function handleQuickRemove(side: CnicSide) {
    if (!onQuickSaveImages) return;
    setUploadError(null);
    setBusySide(side);
    try {
      await onQuickSaveImages(side === "front" ? { cnic_front_image: "" } : { cnic_back_image: "" });
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : "Could not remove CNIC image.");
    } finally {
      setBusySide(null);
    }
  }

  const sides: { side: CnicSide; label: string; src: string; ref: RefObject<HTMLInputElement | null> }[] = [
    { side: "front", label: "CNIC Front", src: frontImage, ref: frontInputRef },
    { side: "back", label: "CNIC Back", src: backImage, ref: backInputRef },
  ];

  const activeSrc = previewSide === "front" ? frontImage : previewSide === "back" ? backImage : "";
  const activeTitle = previewSide === "front"
    ? `CNIC Front — ${customerName}`
    : `CNIC Back — ${customerName}`;

  return (
    <Card className="gap-0 overflow-hidden py-0 shadow-xs">
      <CardHeader
        className={cn(
          "flex flex-col gap-2 bg-muted/35 py-3 [.border-b]:pb-3 sm:flex-row sm:items-center sm:justify-between",
          expanded && "border-b",
        )}
      >
        <h3 className="min-w-0 flex-1">
          <button
            type="button"
            aria-expanded={expanded}
            aria-controls={contentId}
            onClick={() => setExpanded((v) => !v)}
            className="flex w-full cursor-pointer items-start gap-2 rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <ChevronRight
              className={cn(
                "mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform duration-200 motion-reduce:transition-none",
                expanded && "rotate-90",
              )}
              aria-hidden="true"
            />
            <span className="min-w-0 space-y-0.5">
              <span className="flex flex-wrap items-center gap-2 text-sm font-semibold leading-none text-card-foreground">
                <CreditCard className="size-4 shrink-0 text-primary" aria-hidden="true" />
                <span>CNIC &amp; Identity Documents</span>
                <CnicAttachmentBadges hasFront={Boolean(frontImage)} hasBack={Boolean(backImage)} />
              </span>
              <span className="block text-xs font-normal text-muted-foreground">
                CNIC:{" "}
                <span className="font-mono font-medium text-foreground">
                  {cnic ? cnic : "Not provided"}
                </span>
                {" · "}
                {expanded ? "Hide documents" : "Show documents"}
              </span>
            </span>
          </button>
        </h3>
        {canEdit && onEdit ? (
          <Button type="button" variant="outline" size="sm" className="h-8 shrink-0 self-start sm:self-auto" onClick={onEdit}>
            <Pencil className="size-3.5" aria-hidden="true" /> Edit CNIC
          </Button>
        ) : null}
      </CardHeader>

      <div id={contentId} ref={contentRef}>
        <CardContent className="space-y-3 p-4">
        {uploadError ? (
          <p role="alert" className="flex items-center gap-1.5 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            <AlertCircle className="size-3.5 shrink-0" aria-hidden="true" />
            <span>{uploadError}</span>
          </p>
        ) : null}

        <div className="grid gap-4 sm:grid-cols-2">
          {sides.map(({ side, label, src, ref }) => {
            const isBusy = busySide === side;
            return (
              <div key={side} className="flex flex-col gap-2 rounded-lg border bg-muted/15 p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold">{label}</span>
                  {src ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-6 gap-1 px-2 text-xs"
                      onClick={() => setPreviewSide(side)}
                    >
                      <ZoomIn className="size-3" aria-hidden="true" /> Zoom
                    </Button>
                  ) : null}
                </div>

                {canEdit && onQuickSaveImages ? (
                  <input
                    ref={ref}
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    disabled={busySide !== null}
                    onChange={(e) => void handleQuickUpload(side, e)}
                    className="sr-only"
                    aria-label={`Upload ${label}`}
                  />
                ) : null}

                <div className="relative flex aspect-[1.58/1] w-full items-center justify-center overflow-hidden rounded-md border border-dashed border-border/80 bg-background">
                  {isBusy ? (
                    <div className="flex flex-col items-center gap-1.5 text-xs text-muted-foreground">
                      <Loader2 className="size-5 animate-spin text-primary" aria-hidden="true" />
                      <span>Saving…</span>
                    </div>
                  ) : src ? (
                    <button
                      type="button"
                      onClick={() => setPreviewSide(side)}
                      className="group relative h-full w-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      aria-label={`Enlarge ${label} for ${customerName}`}
                    >
                      <img src={src} alt={`${label} — ${customerName}`} className="h-full w-full object-cover" />
                      <span className="absolute inset-0 flex items-center justify-center bg-black/0 text-white opacity-0 transition-all group-hover:bg-black/40 group-hover:opacity-100 group-focus-visible:bg-black/40 group-focus-visible:opacity-100">
                        <span className="inline-flex items-center gap-1 rounded-full bg-black/70 px-3 py-1 text-xs font-medium">
                          <ZoomIn className="size-3.5" aria-hidden="true" /> Click to enlarge
                        </span>
                      </span>
                    </button>
                  ) : (
                    <div className="flex flex-col items-center gap-1.5 px-3 text-center text-xs text-muted-foreground">
                      <CreditCard className="size-6 opacity-45" aria-hidden="true" />
                      <span>No {label.toLowerCase()} uploaded</span>
                    </div>
                  )}
                </div>

                {canEdit && onQuickSaveImages ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7 flex-1 gap-1.5 px-2.5 text-xs"
                      disabled={busySide !== null}
                      onClick={() => ref.current?.click()}
                    >
                      <Upload className="size-3.5" aria-hidden="true" />
                      {src ? "Replace" : "Upload"}
                    </Button>
                    {src ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="h-7 gap-1 px-2 text-xs text-destructive hover:text-destructive"
                        disabled={busySide !== null}
                        onClick={() => void handleQuickRemove(side)}
                        aria-label={`Remove ${label}`}
                      >
                        <Trash2 className="size-3.5" aria-hidden="true" />
                        Remove
                      </Button>
                    ) : null}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
        </CardContent>
      </div>

      <CnicImagePreviewDialog
        open={previewSide !== null && Boolean(activeSrc)}
        onOpenChange={(next) => { if (!next) setPreviewSide(null); }}
        title={activeTitle}
        subtitle={cnic || undefined}
        src={activeSrc}
        alt={activeTitle}
        frontImage={frontImage || undefined}
        backImage={backImage || undefined}
        activeSide={previewSide ?? undefined}
        onSideChange={(s) => setPreviewSide(s)}
      />
    </Card>
  );
}
