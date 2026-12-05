import { I18nextProvider } from "react-i18next";
import { BrowserRouter } from "react-router";
import { AppRoutes } from "@/app/router";
import { AuthProvider } from "@/features/auth/context/AuthContext";
import { ConnectivityProvider } from "@/features/offline/context/ConnectivityContext";
import { ThemeProvider } from "@/features/theme/ThemeContext";
import i18n from "@/i18n";

export function App() {
  return (
    <I18nextProvider i18n={i18n}>
      <ThemeProvider>
        <AuthProvider>
          <ConnectivityProvider>
            <BrowserRouter>
              <AppRoutes />
            </BrowserRouter>
          </ConnectivityProvider>
        </AuthProvider>
      </ThemeProvider>
    </I18nextProvider>
  );
}

export default App;
