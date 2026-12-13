import { PaperclipIcon } from "lucide-react";
import { lazy } from "react";
import type { RouteDef } from "../../router/Router";
import { hashParam } from "../../lib/Hash";
import { ATTACHMENTS_ROUTE, FILE_ROUTE } from "./paths";

// Loaded when the route is first opened (the shell shows a skeleton meanwhile): the main bundle holds no screen.
const AttachmentsScreen = lazy(() => import("./AttachmentsScreen").then((module) => ({ default: module.AttachmentsScreen })));
const FileScreen = lazy(() => import("./FileScreen").then((module) => ({ default: module.FileScreen })));

export const attachmentsRoute: RouteDef = {
  id: "attachments",
  path: ATTACHMENTS_ROUTE,
  title: "Attachments",
  element: () => <AttachmentsScreen key={hashParam("session") ?? ""} />,
  nav: { label: "Attachments", icon: PaperclipIcon, order: 40, place: "options" },
};

// `/files/:id` has no sidebar entry; the attachments entry stays highlighted while a file is open. `?unit=<index>` opens it at a page, slide or sheet.
export const fileRoute: RouteDef = {
  id: "file",
  path: FILE_ROUTE,
  title: "File",
  parent: "attachments",
  element: ({ id }) => <FileScreen key={`${id}/${hashParam("unit") ?? ""}`} fileId={id ?? ""} />,
};
