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

on appendTab(itemsArray, tabTitle, tabURL)
  set rowObj to current application's NSMutableDictionary's dictionary()
  rowObj's setObject:tabTitle forKey:"title"
  rowObj's setObject:tabURL forKey:"url"
  itemsArray's addObject:rowObj
end appendTab

set resultItems to current application's NSMutableArray's array()
set runningApps to current application's NSRunningApplication's runningApplicationsWithBundleIdentifier:"com.google.Chrome"
if (runningApps's |count|()) is 0 then
  return my toJson("not_running", resultItems)
end if

try
  tell application "Google Chrome"
    set winList to every window
    repeat with win in winList
      set winMode to ""
      try
        set rawMode to mode of win
        if rawMode is not missing value then
          set winMode to rawMode as text
        end if
      on error errMsg number errNum
        if errNum is -1743 or errNum is -1744 or errNum is -600 or errNum is -1712 then
          error errMsg number errNum
        end if
        set winMode to ""
      end try

      if winMode is "normal" then
        set tabList to {}
        try
          set tabList to every tab of win
        on error errMsg number errNum
          if errNum is -1743 or errNum is -1744 or errNum is -600 or errNum is -1712 then
            error errMsg number errNum
          end if
          set tabList to {}
        end try

        repeat with tabItem in tabList
          try
            set rawTitle to title of tabItem
            set rawURL to URL of tabItem
            if rawTitle is missing value then
              set safeTitle to ""
            else
              set safeTitle to rawTitle as text
            end if
            if rawURL is missing value then
              set safeURL to ""
            else
              set safeURL to rawURL as text
            end if
            my appendTab(resultItems, safeTitle, safeURL)
          on error errMsg number errNum
            if errNum is -1743 or errNum is -1744 or errNum is -600 or errNum is -1712 then
              error errMsg number errNum
            end if
          end try
        end repeat
      end if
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
