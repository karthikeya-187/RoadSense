import { useContext } from "react";
import { ConnectivityContext } from "@/features/offline/context/connectivityContextStore";

export function useConnectivity() {
  return useContext(ConnectivityContext);
}
