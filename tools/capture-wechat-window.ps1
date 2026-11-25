param([string]$OutputPath='server/target/local-demo/wechat-window.png',[switch]$VisibleCapture)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Drawing
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class PetDemoWindowCapture {
 [StructLayout(LayoutKind.Sequential)] public struct Rect { public int Left,Top,Right,Bottom; }
 [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr window,out Rect rect);
 [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr window,IntPtr dc,uint flags);
 [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr window);
 [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr window,int command);
}
'@
$process=Get-Process wechatdevtools | Where-Object {$_.MainWindowHandle -ne 0} | Select-Object -First 1
if(!$process){throw 'WeChat developer tool window was not found.'}
if($VisibleCapture){
 [PetDemoWindowCapture]::ShowWindow($process.MainWindowHandle,9) | Out-Null
 [PetDemoWindowCapture]::SetForegroundWindow($process.MainWindowHandle) | Out-Null
 Start-Sleep -Milliseconds 350
 if([PetDemoWindowCapture]::GetForegroundWindow() -ne $process.MainWindowHandle){throw 'Target window is not foreground; desktop capture refused.'}
}
$rect=New-Object PetDemoWindowCapture+Rect
if(![PetDemoWindowCapture]::GetWindowRect($process.MainWindowHandle,[ref]$rect)){throw 'Cannot read developer tool window bounds.'}
$bitmap=New-Object Drawing.Bitmap ($rect.Right-$rect.Left),($rect.Bottom-$rect.Top)
$graphics=[Drawing.Graphics]::FromImage($bitmap)
try{
 if($VisibleCapture){$graphics.CopyFromScreen($rect.Left,$rect.Top,0,0,$bitmap.Size)}
 else{
  $dc=$graphics.GetHdc()
  try{if(![PetDemoWindowCapture]::PrintWindow($process.MainWindowHandle,$dc,2)){throw 'Developer tool window capture failed.'}}finally{$graphics.ReleaseHdc($dc)}
 }
}finally{$graphics.Dispose()}
try{$bitmap.Save([IO.Path]::GetFullPath($OutputPath),[Drawing.Imaging.ImageFormat]::Png)}finally{$bitmap.Dispose()}
Write-Output 'Captured only the WeChat developer tool window to the local evidence directory.'
