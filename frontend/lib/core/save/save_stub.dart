import 'dart:typed_data';

Future<String?> saveTextFile(String fileName, String content, String mime) => throw UnsupportedError('Saving files is not supported on this platform');
Future<String?> saveBytesFile(String fileName, Uint8List bytes, String mime) => throw UnsupportedError('Saving files is not supported on this platform');
Future<String?> previewPdf(String fileName, Future<Uint8List> Function() load) => throw UnsupportedError('Preview is not supported on this platform');
