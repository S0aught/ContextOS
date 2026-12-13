use framework "AppKit"
use framework "Foundation"
use scripting additions

on toJson(statusText, itemsArray)
  set rootObj to current application's NSMutableDictionary's dictionary()
  rootObj's setObject:statusText forKey:"status"
  rootObj's setObject:itemsArray forKey:"items"
  set jsonData to current application's NSJSONSerialization's dataWithJSONObject:rootObj options:0 |error|:(missing value)
  return ((current application's NSString's alloc()'s initWithData:jsonData encoding:(current application's NSUTF8StringEncoding)) as text)
end toJson

on appendAlias(itemsArray, targetAlias)
  set folderPath to POSIX path of targetAlias
  set rowObj to current application's NSMutableDictionary's dictionary()
  rowObj's setObject:folderPath forKey:"path"
  itemsArray's addObject:rowObj
end appendAlias

set resultItems to current application's NSMutableArray's array()
set runningApps to current application's NSRunningApplication's runningApplicationsWithBundleIdentifier:"com.apple.finder"
if (runningApps's |count|()) is 0 then
  return my toJson("not_running", resultItems)
end if

try
  tell application "Finder"
    set winList to every Finder window
    repeat with win in winList
      try
        if (class of win) is Finder window then
          set targetAlias to (target of win) as alias
          my appendAlias(resultItems, targetAlias)
        end if
      on error errMsg number errNum
        if errNum is -1743 or errNum is -1744 or errNum is -600 or errNum is -1712 then
          error errMsg number errNum
        end if
      end try
    end repeat
  end tell
on error errMsg number errNum
  if errNum is -600 then
    return my toJson("not_running", current application's NSMutableArray's array())
  end if
  if errNum is -1743 or errNum is -1744 then
    return my toJson("denied", current application's NSMutableArray's array())
  end if
  error errMsg number errNum
end try

return my toJson("ok", resultItems)
