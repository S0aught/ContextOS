use framework "AppKit"
use framework "Foundation"
use scripting additions

-- 使用应用脚本词典的 Apple Event 代码，编译时无需安装或启动 Office。
on documentPaths(bundleID)
  set pathsFound to {}
  tell application id bundleID
    if bundleID is "com.microsoft.Excel" then
      set total to count every «class X141» -- workbook
    else if bundleID is "com.microsoft.Powerpoint" then
      set total to count every «class pptP» -- presentation
    else
      set total to count every «class docu» -- document
    end if
    repeat with idx from 1 to total
      try
        if bundleID is "com.microsoft.Word" then
          set filePath to get «class 1500» of «class docu» idx -- posix full name
        else if bundleID is "com.microsoft.Excel" then
          set filePath to get «class 1773» of «class X141» idx -- full name
        else if bundleID is "com.microsoft.Powerpoint" then
          set filePath to get «class fNam» of «class pptP» idx -- full name
        else
          set filePath to get «class ppth» of «class docu» idx -- Preview path
        end if
        set end of pathsFound to filePath
      on error errMsg number errNum
        -- 跳过无路径或刚关闭的文档，权限、超时等错误交给主进程。
        if errNum is not in {-1728, -1719, -1700} then error errMsg number errNum
      end try
    end repeat
  end tell
  return pathsFound
end documentPaths

on localPath(rawValue)
  if rawValue is missing value then return missing value
  set rawPath to rawValue as text
  if rawPath starts with "/" then return rawPath
  if rawPath starts with "file:///" then
    set fileURL to current application's NSURL's URLWithString:rawPath
    if fileURL is not missing value then return (fileURL's |path|()) as text
  else if rawPath contains ":" and rawPath does not start with ":" and rawPath does not contain "/" then
    -- 部分 Office 版本返回以磁盘卷名开头的 HFS 路径。
    return POSIX path of rawPath
  end if
  return missing value
end localPath

on encodePaths(pathList)
  set rows to current application's NSMutableArray's array()
  repeat with entry in pathList
    try
      set filePath to my localPath(contents of entry)
      if filePath is not missing value then
        set rowObj to current application's NSDictionary's dictionaryWithObject:filePath forKey:"path"
        rows's addObject:rowObj
      end if
    end try
  end repeat
  set rootObj to current application's NSMutableDictionary's dictionary()
  rootObj's setObject:"ok" forKey:"status"
  rootObj's setObject:rows forKey:"items"
  set jsonData to current application's NSJSONSerialization's dataWithJSONObject:rootObj options:0 |error|:(missing value)
  return ((current application's NSString's alloc()'s initWithData:jsonData encoding:(current application's NSUTF8StringEncoding)) as text)
end encodePaths

on run argv
  set bundleID to item 1 of argv
  if bundleID is not in {"com.microsoft.Word", "com.microsoft.Excel", "com.microsoft.Powerpoint", "com.apple.Preview"} then error "Unknown source"
  set runningApps to current application's NSRunningApplication's runningApplicationsWithBundleIdentifier:bundleID
  if (runningApps's |count|()) is 0 then return "{\"status\":\"not_running\",\"items\":[]}"
  return my encodePaths(my documentPaths(bundleID))
end run
