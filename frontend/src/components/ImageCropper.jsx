import React, { useEffect, useRef, useState } from "react";

const HANDLE_CURSORS = {
  nw: "nwse-resize",
  ne: "nesw-resize",
  sw: "nesw-resize",
  se: "nwse-resize",
  n: "ns-resize",
  s: "ns-resize",
  e: "ew-resize",
  w: "ew-resize",
};

const HANDLE_POSITIONS = {
  nw: "-top-1.5 -left-1.5",
  ne: "-top-1.5 -right-1.5",
  sw: "-bottom-1.5 -left-1.5",
  se: "-bottom-1.5 -right-1.5",
  n: "-top-1.5 left-1/2 -translate-x-1/2",
  s: "-bottom-1.5 left-1/2 -translate-x-1/2",
  w: "top-1/2 -left-1.5 -translate-y-1/2",
  e: "top-1/2 -right-1.5 -translate-y-1/2",
};

function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

/**
 * Computes the bounding box dimensions after rotating `width x height` by `angleDeg`,
 * matching Sharp's `rotate(angle)` canvas expansion.
 */
export function getRotatedDimensions(width, height, angleDeg) {
  if (!width || !height) return { width: 0, height: 0 };
  const angle = Number(angleDeg) || 0;
  const normalized = ((angle % 360) + 360) % 360;
  if (normalized === 0 || normalized === 180) {
    return { width, height };
  }
  if (normalized === 90 || normalized === 270) {
    return { width: height, height: width };
  }
  const rad = (angle * Math.PI) / 180;
  const cos = Math.abs(Math.cos(rad));
  const sin = Math.abs(Math.sin(rad));
  return {
    width: Math.max(1, Math.round(width * cos + height * sin)),
    height: Math.max(1, Math.round(width * sin + height * cos)),
  };
}

/**
 * Direct-selection image cropper operating strictly in natural oriented image pixels.
 */
const ImageCropper = ({
  src,
  naturalDimensions,
  rotation = 0,
  crop,
  cropEnabled = false,
  aspectRatio = null,
  onChange,
  onNaturalDimensions,
}) => {
  const mediaRef = useRef(null);
  const imgObjRef = useRef(null);
  const dragStateRef = useRef(null);
  const [renderedSize, setRenderedSize] = useState({ width: 0, height: 0 });
  const [isDragging, setIsDragging] = useState(false);

  const normalizedRotation = (((Number(rotation) || 0) % 360) + 360) % 360;
  const isRotated = normalizedRotation !== 0;

  const orientedDims = getRotatedDimensions(
    naturalDimensions.width,
    naturalDimensions.height,
    Number(rotation) || 0,
  );

  // Measure the rendered media element accurately whenever it mounts or resizes
  useEffect(() => {
    const el = mediaRef.current;
    if (!el) return;

    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setRenderedSize({ width: rect.width, height: rect.height });
      }
    };

    updateSize();
    const observer = new ResizeObserver(updateSize);
    observer.observe(el);
    return () => observer.disconnect();
  }, [src, isRotated, orientedDims.width, orientedDims.height]);

  // Draw rotated preview onto canvas so arbitrary angles & 90/180/270 match Sharp output
  useEffect(() => {
    if (!isRotated || !src || !orientedDims.width || !orientedDims.height) return;
    const canvas = mediaRef.current;
    if (!canvas || canvas.tagName !== "CANVAS") return;

    const drawRotated = (img) => {
      canvas.width = orientedDims.width;
      canvas.height = orientedDims.height;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.save();
      ctx.translate(canvas.width / 2, canvas.height / 2);
      ctx.rotate(((Number(rotation) || 0) * Math.PI) / 180);
      ctx.drawImage(img, -naturalDimensions.width / 2, -naturalDimensions.height / 2);
      ctx.restore();
    };

    if (imgObjRef.current && imgObjRef.current.src === src && imgObjRef.current.complete) {
      drawRotated(imgObjRef.current);
      return;
    }

    const img = new Image();
    img.onload = () => {
      imgObjRef.current = img;
      drawRotated(img);
    };
    img.src = src;
  }, [
    isRotated,
    src,
    rotation,
    naturalDimensions.width,
    naturalDimensions.height,
    orientedDims.width,
    orientedDims.height,
  ]);

  const scaleX =
    orientedDims.width > 0 && renderedSize.width > 0
      ? renderedSize.width / orientedDims.width
      : 1;
  const scaleY =
    orientedDims.height > 0 && renderedSize.height > 0
      ? renderedSize.height / orientedDims.height
      : 1;

  const minCropSize = Math.min(20, Math.max(1, orientedDims.width), Math.max(1, orientedDims.height));

  const clientToNatural = (clientX, clientY) => {
    const rect = mediaRef.current.getBoundingClientRect();
    const relX = clamp(clientX - rect.left, 0, rect.width);
    const relY = clamp(clientY - rect.top, 0, rect.height);
    return {
      x: Math.round(relX / scaleX),
      y: Math.round(relY / scaleY),
    };
  };

  const applyAspectAndClampResize = (mode, startCrop, dxNat, dyNat) => {
    const maxW = orientedDims.width;
    const maxH = orientedDims.height;

    let left = startCrop.x;
    let top = startCrop.y;
    let right = startCrop.x + startCrop.width;
    let bottom = startCrop.y + startCrop.height;

    if (mode.includes("w")) left = clamp(startCrop.x + dxNat, 0, right - minCropSize);
    if (mode.includes("e")) right = clamp(startCrop.x + startCrop.width + dxNat, left + minCropSize, maxW);
    if (mode.includes("n")) top = clamp(startCrop.y + dyNat, 0, bottom - minCropSize);
    if (mode.includes("s")) bottom = clamp(startCrop.y + startCrop.height + dyNat, top + minCropSize, maxH);

    let width = right - left;
    let height = bottom - top;

    if (aspectRatio) {
      if (mode === "n" || mode === "s") {
        width = Math.round(height * aspectRatio);
        if (left + width > maxW) {
          width = maxW - left;
          height = Math.round(width / aspectRatio);
        }
      } else {
        height = Math.round(width / aspectRatio);
        if (mode.includes("n")) {
          top = bottom - height;
          if (top < 0) {
            top = 0;
            height = bottom;
            width = Math.round(height * aspectRatio);
            if (mode.includes("w")) left = right - width;
          }
        } else if (top + height > maxH) {
          height = maxH - top;
          width = Math.round(height * aspectRatio);
          if (mode.includes("w")) left = right - width;
        }
      }
      width = Math.max(minCropSize, Math.min(width, maxW - left));
      height = Math.max(minCropSize, Math.min(height, maxH - top));
    }

    return {
      x: Math.round(left),
      y: Math.round(top),
      width: Math.max(1, Math.round(width)),
      height: Math.max(1, Math.round(height)),
    };
  };

  useEffect(() => {
    const handlePointerMove = (e) => {
      const state = dragStateRef.current;
      if (!state || !mediaRef.current) return;

      if (state.type === "move") {
        const dxNat = Math.round((e.clientX - state.startClientX) / scaleX);
        const dyNat = Math.round((e.clientY - state.startClientY) / scaleY);
        const nextX = clamp(state.startCrop.x + dxNat, 0, orientedDims.width - state.startCrop.width);
        const nextY = clamp(state.startCrop.y + dyNat, 0, orientedDims.height - state.startCrop.height);
        onChange({
          ...state.startCrop,
          x: nextX,
          y: nextY,
        });
      } else if (state.type === "resize") {
        const dxNat = Math.round((e.clientX - state.startClientX) / scaleX);
        const dyNat = Math.round((e.clientY - state.startClientY) / scaleY);
        onChange(applyAspectAndClampResize(state.handle, state.startCrop, dxNat, dyNat));
      } else if (state.type === "create") {
        const dist = Math.hypot(e.clientX - state.startClientX, e.clientY - state.startClientY);
        if (dist < 4) return;
        const curr = clientToNatural(e.clientX, e.clientY);
        const anchor = state.anchorNat;
        let x = Math.min(anchor.x, curr.x);
        let y = Math.min(anchor.y, curr.y);
        let width = Math.max(minCropSize, Math.abs(curr.x - anchor.x));
        let height = Math.max(minCropSize, Math.abs(curr.y - anchor.y));

        if (aspectRatio) {
          height = Math.max(minCropSize, Math.round(width / aspectRatio));
          if (curr.y < anchor.y) y = Math.max(0, anchor.y - height);
          if (y + height > orientedDims.height) {
            height = orientedDims.height - y;
            width = Math.max(minCropSize, Math.round(height * aspectRatio));
          }
          if (curr.x < anchor.x) x = Math.max(0, anchor.x - width);
        }

        width = clamp(width, 1, orientedDims.width - x);
        height = clamp(height, 1, orientedDims.height - y);
        onChange({ x, y, width, height });
      }
    };

    const handlePointerUp = () => {
      if (dragStateRef.current) {
        dragStateRef.current = null;
        setIsDragging(false);
      }
    };

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp);
    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
    };
  }, [scaleX, scaleY, orientedDims.width, orientedDims.height, aspectRatio, minCropSize, onChange]);

  const startMove = (e) => {
    if (!cropEnabled || !crop) return;
    e.stopPropagation();
    e.preventDefault();
    dragStateRef.current = {
      type: "move",
      startClientX: e.clientX,
      startClientY: e.clientY,
      startCrop: { ...crop },
    };
    setIsDragging(true);
  };

  const startResize = (handle) => (e) => {
    if (!cropEnabled || !crop) return;
    e.stopPropagation();
    e.preventDefault();
    dragStateRef.current = {
      type: "resize",
      handle,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startCrop: { ...crop },
    };
    setIsDragging(true);
  };

  const startCreate = (e) => {
    if (!cropEnabled || !orientedDims.width || !orientedDims.height) return;
    e.preventDefault();
    const anchorNat = clientToNatural(e.clientX, e.clientY);
    dragStateRef.current = {
      type: "create",
      startClientX: e.clientX,
      startClientY: e.clientY,
      anchorNat,
    };
    setIsDragging(true);
  };

  const handleKeyDown = (e) => {
    if (!cropEnabled || !crop) return;
    const step = e.shiftKey ? 10 : 1;
    let dx = 0;
    let dy = 0;
    if (e.key === "ArrowLeft") dx = -step;
    if (e.key === "ArrowRight") dx = step;
    if (e.key === "ArrowUp") dy = -step;
    if (e.key === "ArrowDown") dy = step;
    if (dx === 0 && dy === 0) return;

    e.preventDefault();
    onChange({
      ...crop,
      x: clamp(crop.x + dx, 0, orientedDims.width - crop.width),
      y: clamp(crop.y + dy, 0, orientedDims.height - crop.height),
    });
  };

  const boxStyle =
    cropEnabled && crop && renderedSize.width > 0
      ? {
          left: `${crop.x * scaleX}px`,
          top: `${crop.y * scaleY}px`,
          width: `${crop.width * scaleX}px`,
          height: `${crop.height * scaleY}px`,
          boxShadow: "0 0 0 9999px rgba(15, 23, 42, 0.56)",
        }
      : null;

  return (
    <div className="relative flex w-full items-center justify-center overflow-hidden rounded-lg bg-slate-100 p-3 min-h-[340px] max-h-[520px] select-none">
      {!src ? (
        <div className="h-64 w-full animate-pulse rounded bg-slate-200" />
      ) : (
        <div
          className="relative inline-flex items-center justify-center overflow-hidden rounded shadow-xs"
          onPointerDown={startCreate}
          style={{ cursor: cropEnabled ? "crosshair" : "default" }}
        >
          {isRotated ? (
            <canvas
              ref={mediaRef}
              className="block max-h-[480px] max-w-full object-contain"
              style={{
                aspectRatio:
                  orientedDims.width && orientedDims.height
                    ? `${orientedDims.width} / ${orientedDims.height}`
                    : undefined,
              }}
            />
          ) : (
            <img
              ref={mediaRef}
              src={src}
              alt="Source preview"
              draggable={false}
              onLoad={(e) => {
                const { naturalWidth, naturalHeight } = e.target;
                if (naturalWidth && naturalHeight) {
                  onNaturalDimensions?.({ width: naturalWidth, height: naturalHeight });
                }
              }}
              className="block max-h-[480px] max-w-full object-contain"
            />
          )}

          {boxStyle && (
            <div
              role="region"
              aria-label="Crop selection"
              tabIndex={0}
              onPointerDown={startMove}
              onKeyDown={handleKeyDown}
              style={boxStyle}
              className={`absolute border-[1.5px] border-white cursor-move focus:outline-none focus:ring-2 focus:ring-blue-400 ${
                isDragging ? "" : "transition-[box-shadow] duration-150"
              }`}
            >
              {/* Rule-of-thirds guides */}
              <div className="pointer-events-none absolute inset-0 grid grid-cols-3 grid-rows-3">
                <div className="border-r border-b border-white/30" />
                <div className="border-r border-b border-white/30" />
                <div className="border-b border-white/30" />
                <div className="border-r border-b border-white/30" />
                <div className="border-r border-b border-white/30" />
                <div className="border-b border-white/30" />
                <div className="border-r border-white/30" />
                <div className="border-r border-white/30" />
                <div />
              </div>

              {/* Live pixel dimensions badge */}
              <div className="pointer-events-none absolute bottom-1.5 left-1.5 rounded bg-slate-900/80 px-1.5 py-0.5 text-[11px] font-medium text-white tabular-nums">
                {crop.width} × {crop.height} px
              </div>

              {/* 8 Resize handles */}
              {Object.keys(HANDLE_POSITIONS).map((handle) => (
                <div
                  key={handle}
                  onPointerDown={startResize(handle)}
                  style={{ cursor: HANDLE_CURSORS[handle] }}
                  className={`absolute h-3 w-3 rounded-[2px] border border-slate-900 bg-white shadow-xs ${HANDLE_POSITIONS[handle]}`}
                />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default ImageCropper;
