Themes
======
Every .json file in this folder is a theme. L1øıd ships with 10 dark and 10 light themes
(`L1øıd Dark` and `L1øıd Light` are built in; the other 18 live here).

The easy way to make one: Settings > Look > Theme > New theme. Pick three colours and the app
works out the rest; save, and the file appears here. You can copy these files to another computer,
or share one with a friend who drops it into their own "themes" folder (or uses "Import a file").

Writing one by hand: copy an existing file, rename it, change the values. The file name (lowercase
letters, digits and dashes) is the theme's id. Colours are written #rrggbb. All fifteen are needed:

  bg         behind the conversation          panel      the sidebar
  surface    cards, fields, menus             raise      hover and selection
  line       borders                          text       everything you read
  dim        hints and secondary text         accent     buttons, links, the send button
  on-accent  text on accent-coloured buttons  user       your own message bubble
  on-user    text inside your bubble          em         italic and emphasized text
  danger     errors, delete                   ok         the "connected" dot
  code       behind code blocks

"dark": true or false (tells the browser how to draw scrollbars and form controls)
"font": "sans", "serif" or "mono"      "corners": "round" or "sharp"

A file with a mistake is not loaded; the theme list tells you which file and what is wrong.
