import { useTranslation } from "react-i18next";
import { LANDING_CHAPTER_ANCHORS } from "@/features/landing/config/landingConfig";
import {
  DEMO_MAP_MARKERS,
  INDIA_CORRIDOR_PATHS,
  INDIA_LANDMASS_SVG_PATH,
  STATIC_MAP_LAT_GRID,
  STATIC_MAP_LNG_GRID,
  STATIC_MAP_VIEWBOX,
  type DemoHazardCategory,
  type DemoHazardStatus,
} from "@/features/landing/config/staticMapData";

const STATUS_STYLE_MAP: Record<DemoHazardStatus, { fill: string; ring: string; labelKey: string }> =
  {
    unconfirmed: {
      fill: "#FBBF24",
      ring: "rgba(251, 191, 36, 0.2)",
      labelKey: "landing.mapPreview.legend.statuses.unconfirmed",
    },
    confirmed: {
      fill: "#EF4444",
      ring: "rgba(239, 68, 68, 0.22)",
      labelKey: "landing.mapPreview.legend.statuses.confirmed",
    },
    resolved: {
      fill: "#4ADE80",
      ring: "rgba(74, 222, 128, 0.2)",
      labelKey: "landing.mapPreview.legend.statuses.resolved",
    },
  };

const CATEGORY_LEGEND_ITEMS: readonly {
  category: DemoHazardCategory;
  labelKey: string;
}[] = [
  { category: "pothole", labelKey: "landing.mapPreview.legend.categories.pothole" },
  { category: "road_crack", labelKey: "landing.mapPreview.legend.categories.road_crack" },
  {
    category: "damaged_divider",
    labelKey: "landing.mapPreview.legend.categories.damaged_divider",
  },
  {
    category: "damaged_road_sign",
    labelKey: "landing.mapPreview.legend.categories.damaged_road_sign",
  },
];

function renderMarkerGlyph(
  category: DemoHazardCategory,
  fill: string,
  status: DemoHazardStatus,
): React.ReactNode {
  const stroke = "#090A0E";
  const haloRadius = status === "confirmed" ? 11.5 : 9.5;
  const haloFill = STATUS_STYLE_MAP[status].ring;

  switch (category) {
    case "pothole":
      return (
        <>
          <circle r={haloRadius} fill={haloFill} />
          <circle r={5.4} fill={fill} stroke={stroke} strokeWidth={1.6} />
          <circle r={1.8} fill={stroke} />
        </>
      );
    case "road_crack":
      return (
        <>
          <circle r={haloRadius} fill={haloFill} />
          <polygon
            points="0,-6.8 6.8,0 0,6.8 -6.8,0"
            fill={fill}
            stroke={stroke}
            strokeWidth={1.6}
          />
        </>
      );
    case "damaged_divider":
      return (
        <>
          <circle r={haloRadius} fill={haloFill} />
          <rect
            x={-5.2}
            y={-5.2}
            width={10.4}
            height={10.4}
            rx={2}
            fill={fill}
            stroke={stroke}
            strokeWidth={1.6}
          />
        </>
      );
    case "damaged_road_sign":
      return (
        <>
          <circle r={haloRadius} fill={haloFill} />
          <polygon
            points="0,-6.8 6.4,5.2 -6.4,5.2"
            fill={fill}
            stroke={stroke}
            strokeLinejoin="round"
            strokeWidth={1.6}
          />
        </>
      );
  }
}

function CategorySwatch({ category }: { category: DemoHazardCategory }) {
  return (
    <svg width="14" height="14" viewBox="-8 -8 16 16" aria-hidden="true" className="shrink-0">
      {category === "pothole" ? (
        <>
          <circle r={4.8} fill="#D4D4D8" />
          <circle r={1.6} fill="#090A0E" />
        </>
      ) : null}
      {category === "road_crack" ? (
        <polygon points="0,-5.8 5.8,0 0,5.8 -5.8,0" fill="#D4D4D8" />
      ) : null}
      {category === "damaged_divider" ? (
        <rect x={-4.6} y={-4.6} width={9.2} height={9.2} rx={1.6} fill="#D4D4D8" />
      ) : null}
      {category === "damaged_road_sign" ? (
        <polygon points="0,-5.8 5.6,4.6 -5.6,4.6" fill="#D4D4D8" />
      ) : null}
    </svg>
  );
}

/**
 * Strictly frontend-only, non-interactive static India hazard map preview.
 * Zooming, panning, rotation, marker clicks, and map navigation are disabled.
 */
export function LandingMapPreview() {
  const { t } = useTranslation("common");

  return (
    <section
      id={LANDING_CHAPTER_ANCHORS.mapPreview}
      aria-labelledby="landing-map-preview-heading"
      className="rs-map-preview-section"
    >
      <div className="mx-auto w-full max-w-screen-2xl px-4 sm:px-6 lg:px-10">
        <div className="mb-6 flex flex-col gap-3 sm:mb-8 sm:flex-row sm:items-end sm:justify-between">
          <div className="max-w-2xl">
            <p className="rs-landing-kicker">{t("landing.mapPreview.eyebrow")}</p>
            <h2 id="landing-map-preview-heading" className="rs-map-preview-heading">
              {t("landing.mapPreview.headline")}
            </h2>
            <p className="rs-landing-muted mt-2.5">{t("landing.mapPreview.description")}</p>
          </div>

          <span className="rs-map-demo-badge self-start sm:self-end">
            {t("landing.mapPreview.demoLabel")}
          </span>
        </div>

        <div className="rs-map-frame">
          <div
            className="rs-map-viewport"
            role="img"
            aria-label={t("landing.mapPreview.mapAriaLabel", {
              count: DEMO_MAP_MARKERS.length,
            })}
          >
            <svg
              viewBox={STATIC_MAP_VIEWBOX}
              preserveAspectRatio="xMidYMid meet"
              aria-hidden="true"
              focusable="false"
              className="rs-map-svg"
            >
              {/* Coordinate graticule reference grid */}
              <g className="rs-map-graticule">
                {STATIC_MAP_LAT_GRID.map((row) => (
                  <g key={row.label}>
                    <line x1={0} y1={row.y} x2={1000} y2={row.y} />
                    <text x={14} y={row.y - 5}>
                      {row.label}
                    </text>
                  </g>
                ))}
                {STATIC_MAP_LNG_GRID.map((col) => (
                  <g key={col.label}>
                    <line x1={col.x} y1={0} x2={col.x} y2={740} />
                    <text x={col.x + 5} y={726}>
                      {col.label}
                    </text>
                  </g>
                ))}
              </g>

              {/* Mainland India, Lakshadweep, and Andaman & Nicobar geometry */}
              <path d={INDIA_LANDMASS_SVG_PATH} className="rs-map-land" />

              {/* Major national highway corridors */}
              <g className="rs-map-corridors">
                {INDIA_CORRIDOR_PATHS.map((corridorPath, idx) => (
                  <path key={idx} d={corridorPath} />
                ))}
              </g>

              {/* Strictly non-interactive demonstration hazard markers */}
              <g>
                {DEMO_MAP_MARKERS.map((marker) => {
                  const statusSpec = STATUS_STYLE_MAP[marker.status];
                  return (
                    <g key={marker.id} transform={`translate(${marker.x}, ${marker.y})`}>
                      {renderMarkerGlyph(marker.category, statusSpec.fill, marker.status)}
                      {marker.showLabel ? (
                        <text
                          x={marker.dx}
                          y={marker.dy}
                          textAnchor={marker.labelAnchor}
                          className="rs-map-city-label"
                        >
                          {t(`landing.mapPreview.cities.${marker.id}`, {
                            defaultValue: marker.city,
                          })}
                        </text>
                      ) : null}
                    </g>
                  );
                })}
              </g>
            </svg>

            <p className="rs-map-attribution">{t("landing.mapPreview.attribution")}</p>
          </div>

          <div
            className="rs-map-legend-bar"
            role="note"
            aria-label={t("landing.mapPreview.legend.ariaLabel")}
          >
            <div className="rs-map-legend-group">
              <span className="rs-map-legend-group-title">
                {t("landing.mapPreview.legend.statusTitle")}
              </span>
              <ul className="rs-map-legend-list">
                {(Object.keys(STATUS_STYLE_MAP) as DemoHazardStatus[]).map((status) => (
                  <li key={status} className="rs-map-legend-item">
                    <span
                      className="rs-map-status-dot"
                      style={{ backgroundColor: STATUS_STYLE_MAP[status].fill }}
                      aria-hidden="true"
                    />
                    <span>{t(STATUS_STYLE_MAP[status].labelKey)}</span>
                  </li>
                ))}
              </ul>
            </div>

            <div className="rs-map-legend-group">
              <span className="rs-map-legend-group-title">
                {t("landing.mapPreview.legend.categoryTitle")}
              </span>
              <ul className="rs-map-legend-list">
                {CATEGORY_LEGEND_ITEMS.map((item) => (
                  <li key={item.category} className="rs-map-legend-item">
                    <CategorySwatch category={item.category} />
                    <span>{t(item.labelKey)}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
