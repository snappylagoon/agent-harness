import { Activity,createContext,useContext } from "react";
import type { ReactNode } from "react";
export const PanelGeometry=createContext({visible:true,revision:0});
export const useDockPanelGeometry=():{visible:boolean;revision:number}=>useContext(PanelGeometry);
export const useDockPanelVisible=():boolean=>useDockPanelGeometry().visible;
/**
 * Shows and runs its children only while the pane is on screen. Use it for anything that can leave its pane (a portaled panel, menu or
 * dialog): hiding the tab does not hide that by itself. A hidden subtree keeps its React state, and its effects stop until it shows again,
 * so an effect in it must be safe to run again.
 */
export function WhilePaneVisible({children}:{readonly children:ReactNode}){return <Activity mode={useDockPanelVisible()?"visible":"hidden"}>{children}</Activity>;}
