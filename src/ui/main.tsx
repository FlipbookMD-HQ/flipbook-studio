import { lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createBrowserRouter } from "react-router-dom";
import { SongScreen } from "./screens/SongScreen";
import { WorkspaceScreen } from "./screens/WorkspaceScreen";
import { DeckStudioScreen } from "./screens/DeckStudioScreen";
import { ThemesScreen } from "./screens/ThemesScreen";
import { ThemeEditor } from "./screens/ThemeEditor";
import { TemplatesScreen } from "./screens/TemplatesScreen";
import { TemplateEditor } from "./screens/TemplateEditor";
import { BlueprintsScreen } from "./screens/BlueprintsScreen";
import { BlueprintScreen } from "./screens/BlueprintScreen";
import { MediaKitsScreen } from "./screens/MediaKitsScreen";
import { MediaKitScreen } from "./screens/MediaKitScreen";
import { SettingsScreen } from "./screens/SettingsScreen";
import { SetupAdminScreen } from "./screens/SetupAdminScreen";
import { LoginScreen } from "./screens/LoginScreen";
import { AuthGate } from "./auth";
import { Shell } from "./screens/Shell";
import { registerStudioWorker } from "./pwa";
import "./styles.css";
import "./express-theme.css";

registerStudioWorker();

/** US-89: it brings all of Three.js, so it is loaded only when a video is opened. */
const VideoScreen = lazy(async () => ({
  default: (await import("./screens/VideoScreen")).VideoScreen,
}));

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
});

// A data router, so the editor can block navigation while it has unsaved changes.
const router = createBrowserRouter([
  {
    element: <AuthGate />,
    children: [
      { path: "/setup", element: <SetupAdminScreen /> },
      { path: "/login", element: <LoginScreen /> },
      { path: "/", element: <WorkspaceScreen /> },
      { path: "/decks/:id", element: <DeckStudioScreen /> },
      { path: "/decks/:id/slides/:slideId", element: <DeckStudioScreen /> },
      { path: "/songs/:id", element: <SongScreen /> },
      {
        path: "/videos/:id",
        element: (
          <Suspense fallback={<Shell>Loading video…</Shell>}>
            <VideoScreen />
          </Suspense>
        ),
      },
      { path: "/kits/themes", element: <ThemesScreen /> },
      { path: "/kits/themes/new", element: <ThemeEditor /> },
      { path: "/kits/themes/:scope/:name", element: <ThemeEditor /> },
      { path: "/kits/templates", element: <TemplatesScreen /> },
      { path: "/kits/templates/new", element: <TemplateEditor /> },
      { path: "/kits/templates/library/:name", element: <TemplateEditor /> },
      { path: "/kits/templates/deck/:deckId/:name", element: <TemplateEditor /> },
      { path: "/kits/blueprints", element: <BlueprintsScreen /> },
      { path: "/kits/blueprints/new", element: <BlueprintScreen /> },
      { path: "/kits/blueprints/library/:name", element: <BlueprintScreen /> },
      { path: "/kits/blueprints/deck/:deckId", element: <BlueprintScreen /> },
      { path: "/kits/media", element: <MediaKitsScreen /> },
      { path: "/settings", element: <SettingsScreen /> },
      { path: "/kits/media/new", element: <MediaKitScreen /> },
      { path: "/kits/media/library/:name", element: <MediaKitScreen /> },
      { path: "/kits/media/builtin/:name", element: <MediaKitScreen /> },
    ],
  },
]);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      {/* US-89: as a transition, a new page would wait until the marker of a playing song stands still. */}
      <RouterProvider router={router} useTransitions={false} />
    </QueryClientProvider>
  </StrictMode>,
);
