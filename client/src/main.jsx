import React from "react";
import { createRoot } from "react-dom/client";
import DiscordMeeting from "./DiscordMeeting.jsx";
import StandaloneApp from "./StandaloneApp.jsx";
import MeetingStudio from "./MeetingStudio.jsx";
import "./styles/theme.css";
import "./styles/hostPanel.css";

// Detect mode: if in Discord (discordsays.com) use DiscordMeeting, otherwise use StandaloneApp
// Use exact match or subdomain check to prevent spoofing
const IN_DISCORD = typeof window !== "undefined" && (
  window.location.hostname === "discordsays.com" ||
  window.location.hostname.endsWith(".discordsays.com")
);

// For standalone mode, use StandaloneApp (WebSocket-based)
// For Discord Activity mode, use authenticated DiscordMeeting
const params = new URLSearchParams(window.location.search);
const legacy = params.has("room") || params.has("hostKey") || params.has("mode") || params.has("popout") || params.has("standalone") || params.has("as");
const AppComponent = IN_DISCORD ? DiscordMeeting : legacy ? StandaloneApp : MeetingStudio;

createRoot(document.getElementById("root")).render(<AppComponent />);
