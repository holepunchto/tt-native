const { Duplex } = require('streamx')
const binding = require('./binding')

const constants = (exports.constants = {
  SIGINT: binding.SIGINT,
  SIGKILL: binding.SIGKILL,
  SIGTERM: binding.SIGTERM
})

class PTY extends Duplex {
  constructor(file, args, opts) {
    const { width = 80, height = 60, env = null, cwd = null } = opts

    super({ mapWritable: toBuffer })

    this._handle = Buffer.allocUnsafeSlow(binding.sizeofPTY)
    this._running = true
    this._reading = null
    this._writing = null
    this._destroying = null

    this.width = width
    this.height = height

    this.pid = binding.spawn(
      this._handle,
      width,
      height,
      file,
      args,
      env,
      cwd,
      this,
      this._onread,
      this._onexit
    )
  }

  _onread(err, read) {
    if (err) this.destroy(err)
    else {
      const data = this._reading.subarray(0, read)
      this.push(data)

      this._reading = this._reading.subarray(read)
      if (this._reading.byteLength === 0) this._alloc()
    }

    return this._reading
  }

  _onwrite(err) {
    const { cb } = this._writing
    this._writing = null

    if (err) cb(err)
    else cb(null)
  }

  _onexit(status, signal) {
    this._running = false

    switch (signal) {
      case constants.SIGINT:
        signal = 'SIGINT'
        break
      case constants.SIGKILL:
        signal = 'SIGKILL'
        break
      case constants.SIGTERM:
        signal = 'SIGTERM'
        break
      default:
        signal = null
    }

    this.push(null)

    this.emit('exit', status, signal)

    const cb = this._destroying
    this._destroying = null

    if (cb) cb(null)
    else this.end()
  }

  _open(cb) {
    this._alloc()
    binding.read(this._handle, this._reading)
    cb(null)
  }

  _write(data, cb) {
    const req = Buffer.allocUnsafeSlow(binding.sizeofWrite)

    this._writing = {
      req,
      data,
      cb
    }

    binding.write(this._handle, this._writing.req, data, this, this._onwrite)
  }

  _predestroy() {
    if (this._running) this.kill()
  }

  _destroy(cb) {
    if (this._running) this._destroying = cb
    else cb(null)
  }

  _alloc() {
    this._reading = Buffer.allocUnsafeSlow(65536)
  }

  resize(width, height) {
    if (!this._running) throw new Error('Process has exited')

    binding.resize(this._handle, width, height)

    this.width = width
    this.height = height
  }

  kill(signal = constants.SIGINT) {
    if (!this._running) throw new Error('Process has exited')

    if (typeof signal !== 'number') {
      switch (signal) {
        case 'SIGINT':
          signal = constants.SIGINT
          break
        case 'SIGKILL':
          signal = constants.SIGKILL
          break
        case 'SIGTERM':
          signal = constants.SIGTERM
          break
        default:
          throw new Error(`Unsupported signal "${signal}"`)
      }
    }

    binding.kill(this._handle, signal)
  }

  get name() {
    return binding.getName(this._handle)
  }

  // The terminal's current settings, as the flag words of its termios. Live
  // while the process is running, a snapshot of them at exit afterwards.
  attributes() {
    const [iflag, oflag, cflag, lflag] = binding.getAttributes(this._handle)

    return { iflag, oflag, cflag, lflag }
  }
}

exports.spawn = function spawn(file, args, opts) {
  if (Array.isArray(args)) {
    //
  } else if (args === null) {
    args = []
  } else {
    opts = args
    args = []
  }

  if (opts) {
    opts = { ...opts }
  } else {
    opts = {}
  }

  validateSpawnArguments(file, args, opts.cwd, opts.env)

  if (opts.env) {
    const env = []

    for (const key in opts.env) env.push(`${key}=${opts.env[key]}`)

    opts.env = env
  }

  args = [file, ...args]

  return new PTY(file, args, opts)
}

// The arguments are passed on as C strings, so a NUL would cut them short.
function validateSpawnArguments(file, args, cwd, env) {
  validateNoNullBytes(file, 'file')

  for (let i = 0; i < args.length; i++) validateNoNullBytes(String(args[i]), `args[${i}]`)

  if (cwd) validateNoNullBytes(cwd, 'options.cwd')

  if (env) {
    for (const key in env) {
      validateNoNullBytes(key, `options.env['${key}']`)
      validateNoNullBytes(String(env[key]), `options.env['${key}']`)
    }
  }
}

function validateNoNullBytes(value, name) {
  if (value.includes('\0')) {
    throw new TypeError(`The "${name}" argument must not contain null bytes`)
  }
}

function toBuffer(data) {
  return typeof data === 'string' ? Buffer.from(data) : data
}
