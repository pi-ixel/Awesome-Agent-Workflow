#include "sherpa-onnx/c-api/c-api.h"
const SherpaOnnxOfflineRecognizer* init(void){
 SherpaOnnxOfflineRecognizerConfig c={0};
 c.model_config.sense_voice.model="senseready/model.int8.onnx";
 c.model_config.sense_voice.language="auto";
 c.model_config.sense_voice.use_itn=1;
 c.model_config.tokens="senseready/tokens.txt";
 c.model_config.num_threads=1;
 c.model_config.provider="cpu";
 c.feat_config.sample_rate=16000;
 c.feat_config.feature_dim=80;
 c.decoding_method="greedy_search";
 return SherpaOnnxCreateOfflineRecognizer(&c);
}
