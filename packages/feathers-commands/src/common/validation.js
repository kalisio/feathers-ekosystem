import _ from 'lodash'
import AjvModule from 'ajv'
import ajvFormatsModule from 'ajv-formats'

const Ajv = _.get(AjvModule, 'default', AjvModule)
const addFormats = _.get(ajvFormatsModule, 'default', ajvFormatsModule)

// Schemas might use keywords unknown to Ajv (eg example, nullable)
export function createAjv () {
  const ajv = new Ajv({ strict: false, allErrors: true, coerceTypes: false, useDefaults: true })
  addFormats(ajv)
  return ajv
}

const getAjv = _.once(createAjv)
const validators = new WeakMap()

// Validate the input of a command against its input schema,
// returns the list of errors, empty if valid. Defaults declared in the schema are applied to the input.
export function validateCommandInput (descriptor, input) {
  let validate = validators.get(descriptor)
  if (!validate) {
    validate = getAjv().compile(descriptor.inputSchema)
    validators.set(descriptor, validate)
  }
  if (validate(input)) return []
  return _.map(validate.errors, error => `${error.instancePath || 'input'} ${error.message}`)
}
