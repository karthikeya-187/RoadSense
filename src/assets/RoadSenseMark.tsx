import type { SVGProps } from "react";

export function RoadSenseMark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      {...props}
    >
      <rect width="32" height="32" rx="6" fill="#142E4C" />
      <path
        d="M8.5 25.5L13 6.5M23.5 25.5L19 6.5"
        stroke="#F8FAFC"
        strokeWidth="2.25"
        strokeLinecap="round"
      />
      <path
        d="M16 8.5V12M16 15V19M16 22V25.5"
        stroke="#93B4DE"
        strokeWidth="2.25"
        strokeLinecap="round"
      />
    </svg>
  );
}
