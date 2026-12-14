param([string]$Program,[string]$WorkingDirectory,[string]$ArgumentsBase64)
$ErrorActionPreference='Stop'
$child=$null
$stopper=$null
$stage='arguments'
try {
  $items=ConvertFrom-Json ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($ArgumentsBase64)))
  # These fixed build arguments are flags and local file paths, never general shell text.
  foreach($item in $items){if($item -match '["\r\n\x00]' -or $item.EndsWith('\')){throw 'build_argument_refused'}}
  $stage='launch'
  $info=New-Object Diagnostics.ProcessStartInfo
  $info.FileName=$Program
  $info.WorkingDirectory=$WorkingDirectory
  $info.Arguments=($items | ForEach-Object {'"'+$_+'"'}) -join ' '
  $info.UseShellExecute=$false
  $info.CreateNoWindow=$true
  $info.RedirectStandardInput=$true
  $info.RedirectStandardOutput=$true
  $info.RedirectStandardError=$true
  $child=New-Object Diagnostics.Process
  $child.StartInfo=$info
  if(!$child.Start()){throw 'build_start_refused'}
  $child.StandardInput.Close()
  $forwardOut=$child.StandardOutput.BaseStream.CopyToAsync([Console]::OpenStandardOutput())
  $forwardError=$child.StandardError.BaseStream.CopyToAsync([Console]::OpenStandardError())
  # Process.Start supplies the original native handle. Retain it through any external tree targeting.
  $stage='retain'
  $held=$child.Handle
  $birth=$child.StartTime.ToUniversalTime().ToFileTimeUtc()
  $stage='control'
  $control=New-Object byte[] 5
  $request=[Console]::OpenStandardInput().ReadAsync($control,0,$control.Length)
  while(!$child.WaitForExit(100)){
    if($request.IsCompleted){
      if([Text.Encoding]::UTF8.GetString($control,0,$request.GetAwaiter().GetResult()) -cne "STOP`n"){throw 'build_control_refused'}
      if($child.HasExited -or $child.StartTime.ToUniversalTime().ToFileTimeUtc() -ne $birth -or $child.Handle -ne $held){throw 'build_identity_unconfirmed'}
      $stage='stop'
      $stopInfo=New-Object Diagnostics.ProcessStartInfo
      $stopInfo.FileName=Join-Path ([Environment]::GetFolderPath('System')) 'taskkill.exe'
      $stopInfo.Arguments='/PID '+$child.Id+' /T /F'
      $stopInfo.UseShellExecute=$false
      $stopInfo.CreateNoWindow=$true
      $stopInfo.RedirectStandardOutput=$true
      $stopInfo.RedirectStandardError=$true
      $stopper=[Diagnostics.Process]::Start($stopInfo)
      $output=$stopper.StandardOutput.ReadToEndAsync()
      $errors=$stopper.StandardError.ReadToEndAsync()
      if(!$stopper.WaitForExit(5000)){try{$stopper.Kill()}catch{};throw 'build_tree_stop_timeout'}
      if($stopper.ExitCode -ne 0 -or !$child.WaitForExit(2000) -or !$output.Wait(1000) -or !$errors.Wait(1000) -or !$forwardOut.Wait(1000) -or !$forwardError.Wait(1000)){throw 'build_tree_stop_unconfirmed'}
      exit 124
    }
  }
  if(!$forwardOut.Wait(2000) -or !$forwardError.Wait(2000)){throw 'build_output_unconfirmed'}
  exit $child.ExitCode
} catch {
  [Console]::Error.WriteLine('managed_build_owner_cleanup_unconfirmed_'+$stage)
  exit 125
} finally {
  if($stopper){$stopper.Dispose()}
  if($child){$child.Dispose()}
}
