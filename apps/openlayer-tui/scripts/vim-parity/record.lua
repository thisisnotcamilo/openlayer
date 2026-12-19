-- Types the keys of each case into Neovim and records what they leave behind. Run by
-- dump-goldens.ts as `nvim --clean --headless -c 'luafile record.lua'`.
--
-- The keys go through the real main loop, one case per turn of it, and not through `:normal` or
-- `feedkeys(..., 'x')`: those never refresh the column that `j` and `k` aim for.

local cases = vim.json.decode(table.concat(vim.fn.readfile(vim.env.VIM_PARITY_CASES), '\n'))
local results = {}

vim.o.autoindent = false
vim.o.smarttab = false
vim.o.formatoptions = ''
vim.o.tabstop = 1
vim.o.clipboard = ''
vim.o.swapfile = false
vim.o.hidden = true
-- A message that scrolls the screen asks for a key, and would take one from the case.
vim.o.more = false
vim.o.showmode = false
vim.o.report = 99999
vim.o.cmdheight = 10
vim.cmd('mapclear | mapclear!')

local function type_keys(keys)
	vim.api.nvim_feedkeys(vim.api.nvim_replace_termcodes(keys, true, true, true), 'nt', false)
end

local function prepare(case)
	local old = vim.api.nvim_get_current_buf()
	local buffer = vim.api.nvim_create_buf(false, true)
	vim.api.nvim_set_current_buf(buffer)
	vim.api.nvim_buf_delete(old, { force = true })
	if case.text ~= '' then
		-- Without undo levels the text itself is no change that `u` could take back.
		vim.bo.undolevels = -1
		vim.api.nvim_buf_set_lines(buffer, 0, -1, true, vim.split(case.text, '\n', { plain = true }))
		vim.bo.undolevels = 1000
	end
	vim.fn.winrestview({ lnum = 1, col = 0, curswant = 0 })
	vim.fn.setcharsearch({ char = '' })
	vim.fn.setreg('"', case.register, case.register:sub(-1) == '\n' and 'V' or 'v')
end

local function offset(line, column)
	return line == 1 and column - 1 or vim.api.nvim_buf_get_offset(0, line - 1) + column - 1
end

-- A text emptied character by character still has its one line in Neovim, so that `dd` there
-- overwrites the clipboard. A case that goes on from such a text is left out: see dump-goldens.ts.
local went_on_from_empty_line = false
vim.on_key(function()
	local lines = vim.api.nvim_buf_get_lines(0, 0, 2, false)
	local is_empty = #lines == 1 and lines[1] == ''
	if is_empty and vim.fn.wordcount().bytes > 0 and vim.fn.mode() ~= 'i' then
		went_on_from_empty_line = true
	end
end)

local function read()
	local mode = vim.api.nvim_get_mode().mode
	local cursor, anchor = vim.fn.getpos('.'), vim.fn.getpos('v')
	return {
		skipped = went_on_from_empty_line,
		text = table.concat(vim.api.nvim_buf_get_lines(0, 0, -1, true), '\n'),
		cursor = offset(cursor[2], cursor[3]),
		mode = mode,
		anchor = mode:lower() == 'v' and offset(anchor[2], anchor[3]) or nil,
		register = vim.fn.getreg('"'),
		linewise = vim.fn.getregtype('"') == 'V',
	}
end

local function classes()
	local runs, last = {}, nil
	for code = 1, 0x10ffff do
		if code < 0xd800 or code > 0xdfff then
			local class = vim.fn.charclass(vim.fn.nr2char(code))
			if class ~= last then
				runs[#runs + 1] = { code, class }
				last = class
			end
		end
	end
	return runs
end

-- Typed keys go before a timer. `vim.schedule` would run before the keys, in the same turn.
local function after_keys(callback)
	vim.defer_fn(callback, 0)
end

local function run(index)
	if index > #cases then
		local out = assert(io.open(vim.env.VIM_PARITY_RESULTS, 'w'))
		out:write(vim.json.encode({ classes = classes(), results = results }))
		out:close()
		vim.cmd('qall!')
		return
	end
	prepare(cases[index])
	went_on_from_empty_line = false
	type_keys(cases[index].keys)
	after_keys(function()
		results[index] = read()
		type_keys('<C-\\><C-n>')
		after_keys(function()
			run(index + 1)
		end)
	end)
end

vim.schedule(function()
	run(1)
end)
