# Read-only probe shared by the strict driver and its continuous observer.
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, WindowsBase
if (-not ('ComposerErrorProbe' -as [type])) {
  $references=@([System.Windows.Automation.AutomationElement].Assembly.Location, [System.Windows.Automation.AutomationProperty].Assembly.Location, [System.Windows.Rect].Assembly.Location, [System.Diagnostics.Stopwatch].Assembly.Location)
  Add-Type -ReferencedAssemblies $references -TypeDefinition @'
using System;
using System.Diagnostics;
using System.Windows.Automation;
public static class ComposerErrorProbe {
  [System.Runtime.InteropServices.DllImport("user32.dll", EntryPoint="IsWindow")]
  public static extern bool WindowExists(IntPtr window);
  [System.Runtime.InteropServices.DllImport("kernel32.dll", SetLastError=true)]
  public static extern bool GetNamedPipeServerProcessId(IntPtr pipe, out uint pid);
  public static string Read(AutomationElement window) {
    try {
      var clock = Stopwatch.StartNew();
      var nodes = window.FindAll(TreeScope.Descendants, Condition.TrueCondition);
      if (nodes.Count > 5000) return "tree_bound";
      foreach (AutomationElement node in nodes) {
        if (clock.ElapsedMilliseconds > 2000) return "probe_stale";
        var c = node.Current;
        if (c.IsOffscreen) continue;
        if (c.Name == "Application error" || c.Name == "Conversation error" || c.Name == "Message send error") return "visible_error";
        // Sonner's error type is DOM-only. Refuse every visible notification
        // conservatively instead of guessing its severity from its message.
        if (c.ControlType != ControlType.Button && c.Name.StartsWith("Notifications", StringComparison.Ordinal)) {
          var items = node.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.ListItem));
          foreach (AutomationElement item in items) if (!item.Current.IsOffscreen) return "visible_notification";
        }
      }
      return "";
    } catch { return "probe_unavailable"; }
  }
}
'@
}
