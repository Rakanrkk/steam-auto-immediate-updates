local logger = require("logger")
local millennium = require("millennium")

local function on_load()
    logger:info("Loaded rakanrkk.auto-immediate-updates with Millennium " .. millennium.version())
    millennium.ready()
end

local function on_unload()
    logger:info("Unloaded rakanrkk.auto-immediate-updates")
end

local function on_frontend_loaded()
    logger:info("Frontend loaded for rakanrkk.auto-immediate-updates")
end

return {
    on_load = on_load,
    on_unload = on_unload,
    on_frontend_loaded = on_frontend_loaded,
}
