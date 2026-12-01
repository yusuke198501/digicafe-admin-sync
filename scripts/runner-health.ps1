$ErrorActionPreference = 'Continue'
if ($env:COMPUTERNAME -ne 'UF-0049') { throw 'Unexpected host' }
Write-Output "Host: $env:COMPUTERNAME"
Get-CimInstance Win32_OperatingSystem | Select-Object LastBootUpTime | ConvertTo-Json -Compress
Get-CimInstance Win32_Service | Where-Object Name -like 'actions.runner*' | Select-Object Name,State,StartMode,StartName | ConvertTo-Json -Compress
powercfg /query SCHEME_CURRENT SUB_SLEEP
$from=[datetime]'2026-12-01T10:50:00'; $to=[datetime]'2026-12-01T13:15:00'
Get-WinEvent -FilterHashtable @{LogName='System';StartTime=$from;EndTime=$to} -ErrorAction Continue | Where-Object { $_.ProviderName -match 'Kernel-Power|Power-Troubleshooter|Kernel-General|EventLog|Service Control Manager|User32|WindowsUpdateClient' } | Select-Object TimeCreated,Id,ProviderName,Message | ConvertTo-Json -Depth 3
Get-Process Runner.Listener,Runner.Worker -ErrorAction SilentlyContinue | Select-Object ProcessName,StartTime,Id | ConvertTo-Json -Compress
# Emit only service-log timestamps and fixed error categories, never raw log text.
$diag='C:\actions-runner-digicafe-payment\_diag'
$counts=@{}
Get-ChildItem -LiteralPath $diag -Filter 'Runner_*.log' | Where-Object LastWriteTime -ge $from.AddDays(-1) | ForEach-Object {
  Get-Content -LiteralPath $_.FullName | ForEach-Object {
    if ($_ -match '^\[(2026-12-01 (?:02|03|04):[0-9:.]+Z) (ERR|WARN|INFO) (MessageListener|BrokerMessageListener|Runner|RunnerServer|GitHubActionsService|JobDispatcher)\]') {
      $stamp=$Matches[1];$level=$Matches[2];$component=$Matches[3]
      $category=if($_ -match 'timed out|timeout|Timeout'){ 'timeout' }elseif($_ -match 'connect|Connect|network|Network|socket|Socket'){ 'connection' }elseif($_ -match 'session|Session'){ 'session' }elseif($_ -match 'job|Job'){ 'job' }else{ $null }
      if($category){$key=$stamp.Substring(0,16)+' '+$level+' '+$component+' '+$category;$counts[$key]=1+$counts[$key]}
    }
  }
}
$counts.GetEnumerator() | Sort-Object Name | Select-Object Name,Value | ConvertTo-Json -Compress
