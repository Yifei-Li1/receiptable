Pod::Spec.new do |s|
  s.name           = 'ReceiptOcr'
  s.version        = '1.0.0'
  s.summary        = 'On-device receipt text recognition (Apple Vision)'
  s.description    = 'On-device receipt text recognition using Apple Vision with Japanese, Chinese and Korean support'
  s.license        = 'MIT'
  s.author         = 'Receiptable'
  s.homepage       = 'https://github.com/Yifei-Li1/receiptable'
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
  }

  s.source_files = "**/*.{h,m,mm,swift}"
end
