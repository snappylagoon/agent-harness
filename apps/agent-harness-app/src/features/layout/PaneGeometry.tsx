import { createContext,useContext } from "react";
export const PanelGeometry=createContext({visible:true,revision:0});
export const useDockPanelGeometry=():{visible:boolean;revision:number}=>useContext(PanelGeometry);
export const useDockPanelVisible=():boolean=>useDockPanelGeometry().visible;
