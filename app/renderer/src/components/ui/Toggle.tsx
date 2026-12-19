import "./toggle.css";

/** Shared slider switch, matching the existing plugin switches. */
export function Toggle({checked,onChange,disabled=false,ariaLabel}:{checked:boolean;onChange:(value:boolean)=>void;disabled?:boolean;ariaLabel?:string}):JSX.Element {
 return <button type="button" role="switch" aria-checked={checked} aria-label={ariaLabel} disabled={disabled} onClick={()=>onChange(!checked)}
  className="em-toggle relative w-8 h-4 rounded-full overflow-hidden shrink-0 ml-2 disabled:opacity-50">
  <span className="em-toggle-thumb" aria-hidden="true" />
 </button>;
}
