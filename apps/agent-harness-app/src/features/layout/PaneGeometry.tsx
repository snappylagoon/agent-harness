import { createContext,useContext } from "react";
/** Both presentations publish their own visibility fact; native panes never infer activity from cached DOM. */
export const PanelGeometry=createContext({visible:true,revision:0});
export const useDockPanelGeometry=():{visible:boolean;revision:number}=>useContext(PanelGeometry);
export const useDockPanelVisible=():boolean=>useDockPanelGeometry().visible;
