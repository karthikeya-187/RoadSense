import { AlertTriangle, Camera, ImagePlus, Lock, Trash2 } from "lucide-react";
import { useId, useRef, useState, type ChangeEvent } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/Button";
import { LoadingIndicator } from "@/components/ui/LoadingIndicator";
import type { CompressedEvidenceImage, ImageCaptureSource } from "@/features/reporting/types";
import {
  ImageProcessingError,
  MAX_COMPRESSED_EVIDENCE_BYTES,
  prepareEvidenceImage,
} from "@/features/reporting/utils/imageProcessor";

interface PhotoEvidenceInputProps {
  image: CompressedEvidenceImage | null;
  maxAllowedBytes?: number;
  disabled?: boolean;
  onImageChange: (nextImage: CompressedEvidenceImage | null) => void;
}

function formatByteSize(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${Math.round(bytes / 1024)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function PhotoEvidenceInput({
  image,
  maxAllowedBytes = MAX_COMPRESSED_EVIDENCE_BYTES,
  disabled = false,
  onImageChange,
}: PhotoEvidenceInputProps) {
  const { t } = useTranslation("common");
  const cameraInputId = useId();
  const galleryInputId = useId();
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const galleryInputRef = useRef<HTMLInputElement | null>(null);

  const [isProcessing, setIsProcessing] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  const handleFileSelected = async (
    event: ChangeEvent<HTMLInputElement>,
    captureSource: ImageCaptureSource,
  ) => {
    const file = event.target.files?.[0];
    // Reset input value so picking the same corrected file again fires onChange cleanly
    event.target.value = "";
    if (!file || disabled) {
      return;
    }

    setErrorText(null);
    setIsProcessing(true);

    try {
      const processed = await prepareEvidenceImage(file, captureSource, maxAllowedBytes);
      if (image?.previewUrl) {
        URL.revokeObjectURL(image.previewUrl);
      }
      onImageChange(processed);
    } catch (error) {
      if (error instanceof ImageProcessingError) {
        setErrorText(t(`report.photo.errors.${error.code}`));
      } else {
        setErrorText(t("report.photo.errors.decode_failed"));
      }
    } finally {
      setIsProcessing(false);
    }
  };

  const handleRemove = () => {
    if (disabled) {
      return;
    }
    if (image?.previewUrl) {
      URL.revokeObjectURL(image.previewUrl);
    }
    setErrorText(null);
    onImageChange(null);
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2.5">
        <input
          id={cameraInputId}
          ref={cameraInputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          capture="environment"
          disabled={disabled || isProcessing}
          onChange={(e) => {
            void handleFileSelected(e, "camera_capture");
          }}
          className="sr-only"
          aria-label={t("report.photo.takePhotoAria")}
        />
        <input
          id={galleryInputId}
          ref={galleryInputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          disabled={disabled || isProcessing}
          onChange={(e) => {
            void handleFileSelected(e, "gallery_file");
          }}
          className="sr-only"
          aria-label={t("report.photo.chooseFileAria")}
        />

        <Button
          type="button"
          variant="outline"
          size="md"
          disabled={disabled || isProcessing}
          onClick={() => cameraInputRef.current?.click()}
        >
          <Camera className="h-4 w-4" aria-hidden="true" />
          <span>{t("report.photo.takePhoto")}</span>
        </Button>

        <Button
          type="button"
          variant="secondary"
          size="md"
          disabled={disabled || isProcessing}
          onClick={() => galleryInputRef.current?.click()}
        >
          <ImagePlus className="h-4 w-4" aria-hidden="true" />
          <span>{t("report.photo.chooseFile")}</span>
        </Button>

        {image ? (
          <Button
            type="button"
            variant="ghost"
            size="md"
            disabled={disabled || isProcessing}
            onClick={handleRemove}
          >
            <Trash2 className="h-4 w-4" aria-hidden="true" />
            <span>{t("report.photo.remove")}</span>
          </Button>
        ) : null}
      </div>

      <p className="text-xs leading-relaxed text-muted">{t("report.photo.formatHint")}</p>

      {isProcessing ? (
        <div className="rounded-[6px] border border-border bg-subtle/40 p-3">
          <LoadingIndicator label={t("report.photo.compressing")} />
        </div>
      ) : null}

      {errorText ? (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-[6px] border border-hazard-border bg-hazard-bg px-3 py-2 text-xs text-hazard-text"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{errorText}</span>
        </div>
      ) : null}

      {image ? (
        <div className="flex flex-col gap-2.5 rounded-[6px] border border-border bg-subtle/30 p-3">
          <div className="flex justify-center overflow-hidden rounded-[6px] border border-border bg-background">
            <img
              src={image.previewUrl}
              alt={t("report.photo.previewAlt")}
              className="max-h-72 max-w-full object-contain"
            />
          </div>

          <dl className="grid grid-cols-1 gap-1.5 text-xs sm:grid-cols-3">
            <div className="flex flex-col rounded-[6px] border border-border bg-card px-2.5 py-1.5">
              <dt className="text-muted">{t("report.photo.dimensionsLabel")}</dt>
              <dd className="font-medium text-foreground tabular-nums">
                {image.widthPx} x {image.heightPx} px
              </dd>
            </div>
            <div className="flex flex-col rounded-[6px] border border-border bg-card px-2.5 py-1.5">
              <dt className="text-muted">{t("report.photo.compressedSizeLabel")}</dt>
              <dd className="font-medium text-foreground tabular-nums">
                {formatByteSize(image.byteSize)} ({formatByteSize(image.originalSizeBytes)} source)
              </dd>
            </div>
            <div className="flex flex-col rounded-[6px] border border-border bg-card px-2.5 py-1.5">
              <dt className="text-muted">{t("report.photo.captureSourceLabel")}</dt>
              <dd className="font-medium text-foreground">
                {image.captureSource === "camera_capture"
                  ? t("report.photo.sourceCamera")
                  : t("report.photo.sourceGallery")}
              </dd>
            </div>
          </dl>
        </div>
      ) : null}

      <div className="flex items-start gap-2 rounded-[6px] border border-border bg-subtle/40 px-3 py-2 text-xs leading-relaxed text-muted">
        <Lock className="mt-0.5 h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
        <span>{t("report.photo.privacyNotice")}</span>
      </div>
    </div>
  );
}
