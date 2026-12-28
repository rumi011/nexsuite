"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type PointerEvent,
} from "react";
import { Button, Feedback } from "../../components/admin-ui";

const MAX_BYTES = 5 * 1024 * 1024;
const ALLOWED_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const FRAME_SIZE = 240;
const OUTPUT_SIZE = 1200;

export type PackageImageState = {
  action: "NONE" | "KEEP" | "UPLOAD" | "REMOVE";
  blob?: Blob;
  filename?: string;
  previewUrl?: string;
};

export function PackageImageCropper({
  currentImageUrl,
  onChange,
}: {
  currentImageUrl?: string | undefined;
  onChange: (state: PackageImageState) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [sourceUrl, setSourceUrl] = useState<string>("");
  const [mime, setMime] = useState<string>("image/jpeg");
  const [natural, setNatural] = useState<{ w: number; h: number }>({
    w: 0,
    h: 0,
  });
  const [zoom, setZoom] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState<{
    x: number;
    y: number;
    ox: number;
    oy: number;
  } | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string>(currentImageUrl ?? "");
  const [removed, setRemoved] = useState(false);
  const [error, setError] = useState("");

  const renderCrop = useCallback(
    (
      imgSrc: string,
      imgMime: string,
      nat: { w: number; h: number },
      z: number,
      off: { x: number; y: number },
    ) => {
      if (!imgSrc || !nat.w || !nat.h) return;
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement("canvas");
        canvas.width = OUTPUT_SIZE;
        canvas.height = OUTPUT_SIZE;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        const baseScale = Math.max(FRAME_SIZE / nat.w, FRAME_SIZE / nat.h);
        const scale = (baseScale * z * OUTPUT_SIZE) / FRAME_SIZE;
        const drawW = nat.w * scale;
        const drawH = nat.h * scale;
        const dx =
          OUTPUT_SIZE / 2 - drawW / 2 + (off.x * OUTPUT_SIZE) / FRAME_SIZE;
        const dy =
          OUTPUT_SIZE / 2 - drawH / 2 + (off.y * OUTPUT_SIZE) / FRAME_SIZE;
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, OUTPUT_SIZE, OUTPUT_SIZE);
        ctx.drawImage(img, dx, dy, drawW, drawH);
        canvas.toBlob(
          (blob) => {
            if (!blob) return;
            const preview = URL.createObjectURL(blob);
            setPreviewUrl((prev) => {
              if (prev.startsWith("blob:")) URL.revokeObjectURL(prev);
              return preview;
            });
            const ext =
              imgMime === "image/png"
                ? "png"
                : imgMime === "image/webp"
                  ? "webp"
                  : "jpg";
            onChange({
              action: "UPLOAD",
              blob,
              filename: `package-cover.${ext}`,
              previewUrl: preview,
            });
          },
          imgMime,
          0.9,
        );
      };
      img.src = imgSrc;
    },
    [onChange],
  );

  useEffect(() => {
    if (!sourceUrl || !natural.w) return;
    const timer = setTimeout(() => {
      renderCrop(sourceUrl, mime, natural, zoom, offset);
    }, 80);
    return () => clearTimeout(timer);
  }, [sourceUrl, mime, natural, zoom, offset, renderCrop]);

  function handleFile(event: ChangeEvent<HTMLInputElement>) {
    setError("");
    const file = event.target.files?.[0];
    if (!file) return;
    if (!ALLOWED_TYPES.has(file.type)) {
      setError("Upload a JPG, PNG, or WebP image.");
      return;
    }
    if (file.size > MAX_BYTES) {
      setError("Image must be 5 MB or smaller.");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      if (!result) return;
      const probe = new Image();
      probe.onload = () => {
        setMime(file.type);
        setNatural({ w: probe.naturalWidth, h: probe.naturalHeight });
        setZoom(1);
        setOffset({ x: 0, y: 0 });
        setRemoved(false);
        setSourceUrl(result);
      };
      probe.onerror = () => setError("Unable to read the selected image.");
      probe.src = result;
    };
    reader.readAsDataURL(file);
  }

  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    if (!sourceUrl) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragging({
      x: event.clientX,
      y: event.clientY,
      ox: offset.x,
      oy: offset.y,
    });
  }

  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    if (!dragging) return;
    setOffset({
      x: dragging.ox + (event.clientX - dragging.x),
      y: dragging.oy + (event.clientY - dragging.y),
    });
  }

  function onPointerUp() {
    setDragging(null);
  }

  function removeImage() {
    setSourceUrl("");
    setPreviewUrl("");
    setRemoved(true);
    setError("");
    if (inputRef.current) inputRef.current.value = "";
    onChange({ action: currentImageUrl ? "REMOVE" : "NONE" });
  }

  const baseScale =
    natural.w && natural.h
      ? Math.max(FRAME_SIZE / natural.w, FRAME_SIZE / natural.h)
      : 1;

  return (
    <div className="ns-crop-wrap">
      <p>
        Package image (optional): JPG, PNG, or WebP, max 5 MB. Recommended 1200
        × 1200 px.
      </p>
      {error && <Feedback error>{error}</Feedback>}
      <input
        ref={inputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        onChange={handleFile}
      />
      {sourceUrl && (
        <div className="ns-crop-stage">
          <div>
            <div
              className="ns-crop-frame"
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={onPointerUp}
              role="application"
              aria-label="1:1 image crop frame"
            >
              <img
                src={sourceUrl}
                alt="Crop source"
                style={{
                  width: natural.w * baseScale * zoom,
                  height: natural.h * baseScale * zoom,
                  transform: `translate(calc(-50% + ${offset.x}px), calc(-50% + ${offset.y}px))`,
                }}
              />
            </div>
            <label className="ns-crop-controls">
              <span>Zoom ({zoom.toFixed(1)}×)</span>
              <input
                type="range"
                min="1"
                max="3"
                step="0.05"
                value={zoom}
                onChange={(e) => setZoom(Number(e.target.value))}
              />
            </label>
          </div>
          {previewUrl && (
            <div className="ns-crop-preview">
              <p>Card preview</p>
              <div className="ns-package-cover-media">
                <img
                  className="ns-package-cover-img"
                  src={previewUrl}
                  alt="Card preview"
                />
              </div>
            </div>
          )}
        </div>
      )}
      {!sourceUrl && !removed && previewUrl && (
        <div className="ns-crop-preview">
          <p>Current image</p>
          <div className="ns-package-cover-media">
            <img
              className="ns-package-cover-img"
              src={previewUrl}
              alt="Current package"
            />
          </div>
        </div>
      )}
      {(sourceUrl || (!removed && previewUrl)) && (
        <div className="ns-list-toolbar">
          <Button type="button" onClick={() => inputRef.current?.click()}>
            Replace image
          </Button>
          <Button type="button" onClick={removeImage}>
            Remove image
          </Button>
        </div>
      )}
    </div>
  );
}
